# The cats' home: node, git and everyday command line tools. No network, no keys, no project source.
FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends git python3 jq ripgrep less patch file procps tree && rm -rf /var/lib/apt/lists/* \
 && usermod -l maomao -d /home/maomao -m node && groupmod -n maomao node \
 && ln -s /opt/play/play /opt/play/imgcat /usr/local/bin/
ENV PATH=/home/maomao/skills:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
USER maomao
WORKDIR /home/maomao
CMD ["node", "/opt/play/supervisor.js"]
