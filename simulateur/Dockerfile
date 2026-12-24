# Un routeur MikroTik virtuel (RouterOS CHR dans QEMU) et un téléphone virtuel
# (Chromium) qui n'a accès à internet que par ce routeur.
FROM debian:13-slim
RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates chromium curl fonts-dejavu-core iproute2 busybox novnc openssh-client openbox \
      qemu-system-x86 socat sshpass tigervnc-standalone-server unzip websockify \
  && rm -rf /var/lib/apt/lists/*
COPY simulateur/*.sh /usr/local/bin/
COPY simulateur/usine.rsc routeros/base/rb5009-hotspot.rsc /opt/routeur/
RUN cd /usr/local/bin && for f in demarrer routeur nouveau-client; do mv $f.sh $f; done && chmod +x demarrer routeur nouveau-client
CMD ["demarrer"]
