# --- Obraz produkcyjny (alternatywa dla Vercel: własny serwer / VPS) ---
# Build: docker build -t ofertator .
# Run:   docker run -p 3000:3000 --env-file .env.local -v ofertator-data:/app/.data ofertator
# Wolumin -v zapewnia trwałość katalogu .data (klucz API i konta Allegro),
# jeśli nie używasz Upstash Redis.

FROM node:22-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json* ./
RUN npm ci

FROM node:22-alpine AS builder
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
ENV NEXT_TELEMETRY_DISABLED=1
RUN npm run build

FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV PORT=3000
ENV HOSTNAME=0.0.0.0

RUN addgroup -g 1001 -S nodejs && adduser -S nextjs -u 1001

COPY --from=builder /app/public ./public
COPY --from=builder --chown=nextjs:nodejs /app/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/.next/static ./.next/static

# Katalog na dane (klucz API, konta Allegro) — montuj jako wolumin.
RUN mkdir -p /app/.data && chown nextjs:nodejs /app/.data

USER nextjs
EXPOSE 3000
CMD ["node", "server.js"]
