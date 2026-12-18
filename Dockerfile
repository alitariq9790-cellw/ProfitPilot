FROM node:22-alpine
RUN apk add --no-cache openssl
EXPOSE 3000
WORKDIR /app
ENV NODE_ENV=production
COPY package.json ./
COPY extensions ./extensions
RUN npm install --no-audit --no-fund
COPY . .
RUN npx prisma generate && npm run build && npm prune --omit=dev && npm cache clean --force
CMD ["npm", "run", "docker-start"]
