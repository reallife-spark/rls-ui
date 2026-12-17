FROM debian:bookworm-slim

ENV DISPLAY=:1
EXPOSE 5900

# The same desktop as the original arm64 image, rebuilt natively for the
# amd64 user host. Xvfb + fluxbox + xterm on :1, x11vnc on 5900.
RUN apt-get update \
    && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
        xvfb x11vnc fluxbox xterm dbus-x11 fonts-dejavu-core \
    && rm -rf /var/lib/apt/lists/*

CMD ["sh", "-c", "Xvfb :1 -screen 0 1280x800x24 -nolisten tcp & sleep 1; fluxbox -display :1 & xterm -display :1 -maximized -fa 'DejaVu Sans Mono' -fs 12 & x11vnc -display :1 -forever -shared -nopw -rfbport 5900 -noxdamage & wait"]
