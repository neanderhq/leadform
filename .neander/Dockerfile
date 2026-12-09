ARG NEANDER_RUNTIME_BASE=alpine:3.24@sha256:f59abe656b692d901e184be3445e084786602108599d2a51d229c0f5a48c71bf
FROM node:26.13.1-alpine3.24@sha256:6bd9ab43c0ec0190ca7b2d193906cb8b7edf6e7f4afa43ddeccd6452710bffb5 AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY --chown=node:node server.js response-alerts.js response-alert-email.js ./
COPY --chown=node:node db ./db
COPY --chown=node:node public ./public
COPY .neander/entrypoint.sh /usr/local/bin/neander-entrypoint
RUN npm run build && chmod 755 /usr/local/bin/neander-entrypoint

FROM ${NEANDER_RUNTIME_BASE}
RUN apk upgrade --no-cache \
    && apk add --no-cache ca-certificates libstdc++ libatomic libcrypto3 libssl3 \
    && addgroup -g 1000 node && adduser -D -u 1000 -G node node
COPY --from=build /usr/local/bin/node /usr/local/bin/node
WORKDIR /app
COPY --from=build /app/package.json /app/package-lock.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/server.js /app/response-alerts.js /app/response-alert-email.js ./
COPY --from=build --chown=node:node /app/db ./db
COPY --from=build --chown=node:node /app/public ./public
COPY --from=build /usr/local/bin/neander-entrypoint /usr/local/bin/neander-entrypoint
USER node
ENV NODE_ENV=production PORT=8080
EXPOSE 8080
ENTRYPOINT ["/usr/local/bin/neander-entrypoint"]
CMD ["node", "server.js"]
