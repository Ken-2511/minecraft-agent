# The cats' home: node, git and everyday command line tools. No network, no keys, no project source.
FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends git python3-minimal ripgrep less procps tree && rm -rf /var/lib/apt/lists/* \
 && usermod -l maomao -d /home/maomao -m node && groupmod -n maomao node \
 && ln -s /opt/play/play /usr/local/bin/play
USER maomao
WORKDIR /home/maomao
CMD ["node", "/opt/play/supervisor.js"]
