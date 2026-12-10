# GymPulse: app do cliente + painel + API num container só.
# Os dados (banco SQLite, fotos, modelos 3D) ficam em /app/backend/data e /app/backend/uploads:
# monte um disco persistente nesses caminhos, senão tudo some a cada deploy.
FROM node:24-slim

WORKDIR /app/backend
COPY backend/package.json backend/package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY backend/ ./
COPY frontend/ /app/frontend/

ENV NODE_ENV=production PORT=5070 TRUST_PROXY=1
EXPOSE 5070
VOLUME ["/app/backend/data", "/app/backend/uploads"]

HEALTHCHECK --interval=30s --timeout=5s CMD node -e "fetch('http://localhost:'+process.env.PORT+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "server.js"]
