# Build it from the root of the repository:
#   docker build -t orbit-box:debian13 -f docker/orbit-box-debian13/Dockerfile .
# Add --build-arg HOME_CLI=1 for a server that sets HOME_CLI=1, so that a Home has Claude Code, Codex and Grok.
FROM golang:1.27.4-trixie AS tailnet
WORKDIR /tailnet
COPY sidecar/tailnet/go.mod sidecar/tailnet/go.sum ./
RUN go mod download
COPY sidecar/tailnet ./
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /orbit-tailnet .

FROM node:24.24.0-trixie-slim AS build
WORKDIR /opt/orbit
COPY package.json package-lock.json ./
RUN npm ci
COPY docker/orbit-box-debian13/package.json docker/orbit-box-debian13/package-lock.json ./docker/orbit-box-debian13/
RUN npm ci --omit=dev --prefix docker/orbit-box-debian13
ADD --checksum=sha256:5066103959ef4e9b10f37e5a148627360dd8414e4cf8a7db92bdbd022e728aaa https://github.com/novnc/noVNC/archive/refs/tags/v1.6.0.tar.gz /tmp/novnc.tar.gz
RUN mkdir /opt/novnc && tar -xzf /tmp/novnc.tar.gz -C /opt/novnc --strip-components=1
COPY scripts/build-go.mjs ./scripts/
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
COPY scripts/package-gmail.mjs scripts/package-github.mjs ./scripts/
# Google sign-in does not work in a box, so its public image gets no Google client.
ENV SKYDOCKED_GOOGLE_CLIENT_URL=
RUN npm run build && chmod +x dist/cli.js
# npm prune renames each folder it deletes, and Docker copies a folder of an earlier layer to rename it. That took nine minutes, and this takes seconds.
RUN npm ci --omit=dev
COPY apps/mobile/relay ./apps/mobile/relay
COPY docker/orbit-box-debian13 ./docker/orbit-box-debian13

FROM node:24.24.0-trixie-slim
RUN apt-get update \
  && apt-get install --yes --no-install-recommends \
    adwaita-icon-theme bubblewrap ca-certificates chromium curl fonts-noto-color-emoji fonts-noto-core git \
    libnss3-tools lxterminal openbox openssh-client pcmanfm procps tini tint2 x11vnc xauth xdg-utils xvfb \
  && rm -rf /var/lib/apt/lists/* \
  && userdel --remove node \
  && useradd --create-home --uid 1000 --shell /bin/bash orbit \
  && install -d -m 1777 /tmp/.X11-unix \
  && install -d -o orbit -g orbit /workspace \
  && install -d -o orbit -g orbit -m 700 /run/orbit \
  && sed -i 's/^Icon=.*/Icon=folder/' /usr/share/applications/pcmanfm.desktop \
  && ln -s /opt/orbit/dist/cli.js /usr/local/bin/agentctl
COPY --from=build /opt/novnc /opt/novnc
COPY --from=build /opt/orbit /opt/orbit
COPY --from=tailnet /orbit-tailnet /opt/orbit/dist/orbit-tailnet
RUN /opt/orbit/dist/orbit-tailnet --help
ARG HOME_CLI=0
RUN if [ "$HOME_CLI" = 1 ]; then \
    npm install --global --no-fund --no-audit $(node /opt/orbit/docker/orbit-box-debian13/home-cli.mjs) && npm cache clean --force; \
  fi
# An image without this label cannot work for a Bot of another computer, so Skydocked replaces it before it makes a new box.
LABEL orbit.tools=1
ENV AGENTD_HOME=/home/orbit/.agentd DISPLAY=:0 LANG=C.UTF-8 ORBIT_RUN=/run/orbit XAUTHORITY=/run/orbit/xauthority
USER orbit
WORKDIR /workspace
VOLUME ["/workspace", "/home/orbit"]
HEALTHCHECK --interval=30s --timeout=5s --retries=3 --start-period=60s --start-interval=250ms \
  CMD curl --fail --silent --output /dev/null "http://127.0.0.1:$ORBIT_BOX_PORT/healthz"
ENTRYPOINT ["tini", "--", "/opt/orbit/docker/orbit-box-debian13/entrypoint.sh"]
