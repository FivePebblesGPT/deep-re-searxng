FROM mcr.microsoft.com/playwright:v1.65.2-noble
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY src/ src/
ENV IEEE_XPLORE_HEADLESS=false TINI_KILL_PROCESS_GROUP=1
USER pwuser
CMD ["xvfb-run", "--auto-servernum", "node", "src/main.js"]
