# Bot opponent service (spec 006 research R8). The bundle is built locally (`npm run build`, it
# includes the shared bot brain from web/src); the image only installs runtime dependencies.
FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY dist ./dist
USER node
EXPOSE 8787
CMD ["node", "dist/main.js"]
