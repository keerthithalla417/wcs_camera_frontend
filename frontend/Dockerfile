FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build

FROM nginx:stable-alpine
RUN apk add --no-cache ca-certificates
ENV WMS_FRONTEND_API_UPSTREAM=http://api:8000 \
    NGINX_ENVSUBST_FILTER=^WMS_FRONTEND_API_UPSTREAM$
COPY nginx.conf.template /etc/nginx/templates/default.conf.template
COPY --from=build /app/dist /usr/share/nginx/html
