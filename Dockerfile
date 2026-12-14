FROM node:24-slim
WORKDIR /usr/src/app
ENV NODE_ENV="production"
# Probot listens on localhost by default, which is unreachable from outside the container
ENV HOST="0.0.0.0"
RUN npm install -g pnpm@12.6.0
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --prod --frozen-lockfile
COPY . .
USER node
EXPOSE 3000
CMD [ "node_modules/.bin/probot", "run", "./app.ts" ]
