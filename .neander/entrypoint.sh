#!/bin/sh
set -eu
bundle=/run/secrets/neander_environment
while IFS= read -r line || [ -n "$line" ]; do
  case "$line" in
    DATABASE_URL=*) export DATABASE_URL="${line#*=}" ;;
    APP_ORIGIN=*) export APP_ORIGIN="${line#*=}" ;;
    TRUSTED_CLIENT_IP_HEADER=*) export TRUSTED_CLIENT_IP_HEADER="${line#*=}" ;;
    OWNER_PASSWORD=*) export OWNER_PASSWORD="${line#*=}" ;;
    SESSION_SECRET=*) export SESSION_SECRET="${line#*=}" ;;
    LEADFORM_ALERT_TO=*) export LEADFORM_ALERT_TO="${line#*=}" ;;
    LEADFORM_RESEND_API_KEY=*|LEADFORM_ALERT_FROM=*|NEANDER_EMAIL_API_URL=*) ;;
    AWS_REGION=*|NEANDER_EMAIL_FROM=*|AWS_SES_CONFIGURATION_SET=*) export "$line" ;;
    NEANDER_AUTH_PROJECT_ID=*|NEANDER_AUTH_TENANT_ID=*|NEANDER_AUTH_API_KEY=*|NEANDER_AUTH_DOMAIN=*|NEANDER_AUTH_PROVIDERS=*|NEANDER_AUTH_FIRST_PUBLISHER_URL=*|NEANDER_AUTH_CREDENTIAL_MODE=*) export "$line" ;;
    '') ;;
    *) echo "unexpected environment entry" >&2; exit 1 ;;
  esac
done < "$bundle"
exec "$@"
