FROM node:24-slim
WORKDIR /app
COPY package.json server.mjs ./
COPY public ./public
ENV NODE_ENV=production HOST=0.0.0.0 PORT=4173 DB_PATH=/data/hustlers.sqlite
EXPOSE 4173
VOLUME ["/data"]
CMD ["node","server.mjs"]
