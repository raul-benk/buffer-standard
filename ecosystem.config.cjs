module.exports = {
  apps: [
    {
      name: "buffer-zoi-webhook",
      script: "webhook-mensagem-recente.js",
      cwd: "/var/www/buffer-zoi",
      instances: 1,
      exec_mode: "fork",
      autorestart: true,
      watch: false,
      max_memory_restart: "300M",
      env: {
        NODE_ENV: "production",
      },
      out_file: "/var/log/buffer-zoi/webhook.out.log",
      error_file: "/var/log/buffer-zoi/webhook.err.log",
      time: true,
    },
  ],
};
