const subject = 'New Neander Lead Capture Forms response';
const heading = 'New form response';
const message = 'A form received a new response. Sign in to view it:';
const footer = 'You received this email because alerts are enabled for this form.';
const characters = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

function alertLayout(actionUrl) {
  const href = actionUrl.replace(/[&<>"']/g, character => characters[character]);
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${subject}</title>
  <style>a:focus { outline: 3px solid #4355c5; outline-offset: 4px; }</style>
</head>
<body style="margin:0;background:#f7f7f5;color:#202124;font-family:Arial,sans-serif;">
  <div aria-hidden="true" style="display:none;max-height:0;max-width:0;overflow:hidden;mso-hide:all;">${message}</div>
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f7f7f5;">
    <tr>
      <td align="center" style="padding:32px 16px;">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:544px;border:1px solid #e5e5e0;border-radius:14px;background:#ffffff;text-align:left;">
          <tr>
            <td style="padding:28px 24px 24px;">
              <p style="margin:0 0 24px;color:#202124;font-size:21px;line-height:28px;font-weight:bold;">Neander Lead Capture Forms</p>
              <h1 style="margin:0 0 12px;color:#202124;font-size:27px;line-height:34px;">${heading}</h1>
              <p style="margin:0 0 22px;color:#474751;font-size:16px;line-height:25px;">${message}</p>
              <a href="${href}" style="display:inline-block;padding:12px 18px;border-radius:8px;background:#4355c5;color:#ffffff;font-size:16px;font-weight:bold;line-height:22px;text-decoration:underline;">View responses</a>
            </td>
          </tr>
          <tr>
            <td style="padding:17px 24px 20px;border-top:1px solid #e5e5e0;color:#52525e;font-size:13px;line-height:20px;">${footer}</td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

export function renderResponseAlert(appOrigin, formId, branded) {
  const actionUrl = `${appOrigin}/responses/${encodeURIComponent(formId)}`;
  const plain = `${message}\n\n${actionUrl}`;
  return {
    Subject: { Data: subject },
    Body: branded
      ? { Text: { Data: `${plain}\n\n${footer}` }, Html: { Data: alertLayout(actionUrl) } }
      : { Text: { Data: plain } },
  };
}
