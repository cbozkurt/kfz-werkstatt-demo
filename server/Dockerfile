FROM node:22-alpine
RUN apk add --no-cache tzdata
ENV TZ=Europe/Vienna NODE_ENV=production NODE_OPTIONS=--disable-warning=ExperimentalWarning \
    WERKPULT_DATA=/data WERKPULT_BACKUP=/backup WERKPULT_BIND=0.0.0.0 WERKPULT_PROXY=1
WORKDIR /app
COPY index.html sw.js app.webmanifest favicon.svg icon-192.png icon-512.png apple-touch-icon.png ./
COPY vendor ./vendor
COPY marke ./marke
COPY server/*.mjs server/client.js ./server/
RUN mkdir -p /data /backup && chown node:node /data /backup
USER node
VOLUME ["/data", "/backup"]
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s CMD wget -qO- http://127.0.0.1:8080/healthz || exit 1
CMD ["node", "server/werkpult.mjs"]
