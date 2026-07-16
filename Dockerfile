FROM node:20-alpine

WORKDIR /app

RUN echo '{ \
  "name": "trackstat-server", \
  "version": "1.0.0", \
  "description": "Real-time Roblox account monitoring server", \
  "main": "app.js", \
  "scripts": { \
    "start": "node app.js" \
  }, \
  "dependencies": { \
    "express": "^4.18.2" \
  }, \
  "engines": { \
    "node": ">=20.0.0" \
  } \
}' > package.json

RUN npm install --production

COPY app.js .

EXPOSE 3001

HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD node -e "require('http').get('http://localhost:3001/health', (r) => process.exit(r.statusCode === 200 ? 0 : 1))"

USER node

CMD ["npm", "start"]