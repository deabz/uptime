FROM node:22-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build

# One image, three jobs: web (default), worker, and migrate.
FROM node:22-slim
WORKDIR /app
# Name lookups use Node's thread pool, and the default of 4 lets a few slow ones hold up every check.
ENV NODE_ENV=production HOSTNAME=0.0.0.0 PORT=3000 UV_THREADPOOL_SIZE=64
COPY --from=build --chown=node:node /app/.next/standalone ./
COPY --from=build --chown=node:node /app/dist ./dist
COPY --from=build --chown=node:node /app/drizzle ./drizzle
USER node
EXPOSE 3000
# Migrations run first and do nothing when the database is already up to date.
# With the worker inside, it handles shutdown itself so that an alert being sent can finish.
CMD ["sh", "-c", "node dist/migrate.cjs && if [ \"$RUN_WORKER_IN_WEB\" = true ]; then export NEXT_MANUAL_SIG_HANDLE=true; fi && exec node server.js"]
