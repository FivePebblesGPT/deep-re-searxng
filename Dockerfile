FROM mcr.microsoft.com/playwright:v1.65.2-noble
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY src/ src/
USER pwuser
CMD ["node", "src/main.js"]
