# Deploy na VPS (Ubuntu + PM2 + Nginx + SSL)

## 1) Preparacao da VPS

```bash
sudo apt update && sudo apt upgrade -y
sudo apt install -y curl git nginx
curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
sudo apt install -y nodejs
sudo npm i -g pm2
```

## 2) Copiar projeto

```bash
sudo mkdir -p /var/www
cd /var/www
git clone <SEU_REPO_GIT> buffer-zoi
cd buffer-zoi
npm ci --omit=dev
```

## 3) Configurar ambiente

```bash
cp .env.example .env
nano .env
```

Campos obrigatorios no `.env`:
- `PIT_TOKEN`
- `LOCATION_ID`
- `WEBHOOK_DRY_RUN=false` (para producao)
- `WORKFLOW_AFTER_UPDATE_ID`

## 4) Subir processo com PM2

```bash
sudo mkdir -p /var/log/buffer-zoi
pm2 start ecosystem.config.cjs
pm2 save
pm2 startup
```

Validar:

```bash
pm2 status
curl http://127.0.0.1:8080/health
```

## 5) Configurar Nginx (dominio)

Crie arquivo:

```bash
sudo nano /etc/nginx/sites-available/buffer-zoi
```

Conteudo:

```nginx
server {
    listen 80;
    server_name webhook.seudominio.com;

    location / {
        proxy_pass http://127.0.0.1:8080;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

Ativar:

```bash
sudo ln -s /etc/nginx/sites-available/buffer-zoi /etc/nginx/sites-enabled/buffer-zoi
sudo nginx -t
sudo systemctl restart nginx
```

## 6) SSL com Certbot

```bash
sudo apt install -y certbot python3-certbot-nginx
sudo certbot --nginx -d webhook.seudominio.com
```

## 7) Endpoint final para automacao

Use:

```text
https://webhook.seudominio.com/webhook/ghl/mensagem-recente
```

Payload:

```json
{
  "locationId": "{{location.id}}",
  "contactId": "{{contact.id}}"
}
```

## 8) Comandos de operacao

```bash
pm2 logs buffer-zoi-webhook
pm2 restart buffer-zoi-webhook
pm2 stop buffer-zoi-webhook
pm2 delete buffer-zoi-webhook
```

## 9) Teste rapido

```bash
curl -X POST https://webhook.seudominio.com/webhook/ghl/mensagem-recente \
  -H "Content-Type: application/json" \
  -d '{"locationId":"SUA_LOCATION_ID","contactId":"UM_CONTACT_ID_VALIDO"}'
```
