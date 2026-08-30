FROM node:20-alpine

# su-exec : ajuster les droits du volume en root, puis abandonner les privileges.
# tzdata : sans ce paquet, seul Node connait TZ (via ses donnees ICU), les
# outils systeme du conteneur restent en UTC.
RUN apk add --no-cache su-exec tzdata

WORKDIR /app

# package-lock.json inclus : npm ci installe des versions figees, la ou
# npm install pouvait remonter des versions differentes a chaque build.
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY . .

RUN mkdir -p /app/data

COPY docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
RUN chmod +x /usr/local/bin/docker-entrypoint.sh

EXPOSE 3055

# /health ne demande pas d'authentification et suit la variable PORT.
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "const p=process.env.PORT||3000;require('http').get({host:'127.0.0.1',port:p,path:'/health',timeout:4000},r=>process.exit(r.statusCode===200?0:1)).on('error',()=>process.exit(1))"

ENTRYPOINT ["docker-entrypoint.sh"]
CMD ["node", "server.js"]
