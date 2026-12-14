FROM node:24-slim
WORKDIR /usr/src/app
RUN npm install -g pnpm@12.6.0
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --prod --frozen-lockfile
ENV NODE_ENV="production"
COPY . .
CMD [ "pnpm", "start" ]
