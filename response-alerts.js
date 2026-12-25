import { SendEmailCommand, SESv2Client } from '@aws-sdk/client-sesv2';
import { renderResponseAlert } from './response-alert-email.js';

const maxAttempts = 5;
const brandedFormat = 'branded-html-v1';

export function createResponseAlerts(pool, appOrigin, environment = process.env) {
  const from = environment.NEANDER_EMAIL_FROM?.trim();
  const configurationSet = environment.AWS_SES_CONFIGURATION_SET?.trim();
  const available = Boolean(from && configurationSet && environment.AWS_REGION);
  const binding = available ? { from, configuration_set: configurationSet, format: brandedFormat } : null;
  // SES SendEmail has no idempotency key. Only retry a definite throttle.
  const ses = available ? new SESv2Client({ maxAttempts: 1 }) : null;
  let running = false;

  async function attempt(job) {
    const message = job.payload;
    if (message.from !== from || message.configuration_set !== configurationSet
        || message.recipient !== job.alert_recipient || message.recipient_revision !== job.recipient_revision) {
      return { state: 'failed' };
    }

    try {
      const reply = await ses.send(new SendEmailCommand({
        FromEmailAddress: from,
        ConfigurationSetName: configurationSet,
        Destination: { ToAddresses: [message.recipient] },
        // Unversioned jobs may already have attempted the original text-only payload.
        Content: { Simple: renderResponseAlert(appOrigin, message.form_id, message.format === brandedFormat) },
      }), { abortSignal: AbortSignal.timeout(5000) });
      if (reply.MessageId) return { state: 'accepted', id: reply.MessageId };
      console.warn('Leadform SES response did not include a message ID.');
      return { state: 'unconfirmed' };
    } catch (error) {
      if (error.name === 'TooManyRequestsException') {
        return job.attempts < maxAttempts ? { state: 'queued', delay: 5 * 2 ** job.attempts } : { state: 'failed' };
      }
      const status = error.$metadata?.httpStatusCode;
      if ((status >= 400 && status < 500) || error.name === 'CredentialsProviderError') return { state: 'failed' };
      const reason = error.name === 'AbortError' || error.name === 'TimeoutError'
        ? 'request timed out'
        : Number.isInteger(status) ? `HTTP ${status}` : 'no HTTP response';
      console.warn(`Neander Lead Capture Forms SES acceptance could not be confirmed (${reason}).`);
      return { state: 'unconfirmed' };
    }
  }

  async function processQueue(responseId = null) {
    const batch = responseId === null;
    if (!available || (batch && running)) return;
    if (batch) running = true;
    try {
      if (batch) {
        await pool.query(`
          UPDATE response_alerts SET state=CASE WHEN state='sending' THEN 'unconfirmed' ELSE 'failed' END
          WHERE (state='sending' AND available_at <= now())
             OR (state='queued' AND created_at <= now() - interval '23 hours')
        `);
      }

      const limit = batch ? 10 : 1;
      for (let i = 0; i < limit; i++) {
        const { rows: [job] } = await pool.query(`
          WITH claimed AS (
            UPDATE response_alerts
            SET state='sending', attempts=attempts+1, available_at=now()+interval '30 seconds'
            WHERE response_id=(
              SELECT response_id FROM response_alerts
              WHERE state='queued' AND (
                ($1::text IS NULL AND available_at<=now())
                OR (response_id=$1 AND attempts=0)
              )
              ORDER BY available_at, response_id
              FOR UPDATE SKIP LOCKED LIMIT 1
            )
            RETURNING response_id, payload, attempts
          )
          SELECT claimed.*, w.alert_recipient, w.recipient_revision
          FROM claimed LEFT JOIN leadform_workspace w ON w.id=1
        `, [responseId]);
        if (!job) break;
        const result = await attempt(job);
        await pool.query(`
          UPDATE response_alerts
          SET state=$1, provider_id=$2, available_at=now()+$3::integer*interval '1 second'
          WHERE response_id=$4 AND state='sending' AND attempts=$5
        `, [result.state, result.id ?? null, result.delay ?? 0, job.response_id, job.attempts]);
      }
    } catch {
      console.error('Leadform response alert queue could not be processed.');
    } finally {
      if (batch) running = false;
    }
  }

  return { available, binding, processQueue };
}
