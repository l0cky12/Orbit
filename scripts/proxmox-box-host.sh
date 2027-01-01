#!/usr/bin/env bash
# Turns a fresh Debian 13 VM into a host for Skydocked boxes. Run it as root inside the VM. It is safe to run again.
set -euo pipefail

usage() {
  cat <<'USAGE'
usage: proxmox-box-host.sh --ssh-key "<public key>" [options]

  --ssh-key KEY       the public SSH key of the computer that runs Skydocked
  --ts-authkey KEY    join Tailscale without a browser (or set TS_AUTHKEY)
  --lan-only          skip Tailscale; phones cannot reach the boxes
  --allow-lan         let boxes reach your home network
  --ref REF           the branch or tag of Skydocked to build the box image from (default: main)
  --image-context DIR build the box image from this checkout instead
USAGE
}

fail() {
  echo "error: $*" >&2
  exit 1
}
step() { echo "==> $*"; }

readonly REPO=https://github.com/l0cky12/grok-bot-clone.git
readonly IMAGE=orbit-box:debian13
# A host from before the rename keeps its user, because saved addresses name it.
if id orbit >/dev/null 2>&1; then BOX_USER=orbit; else BOX_USER=skydocked; fi
readonly BOX_USER
ssh_key='' ts_authkey=${TS_AUTHKEY:-} lan_only=false allow_lan=false ref=main image_context=''

while (($#)); do
  case $1 in
    --ssh-key | --ts-authkey | --ref | --image-context) [[ -n ${2:-} ]] || fail "$1 needs a value" ;;&
    --ssh-key) ssh_key=$2 && shift 2 ;;
    --ts-authkey) ts_authkey=$2 && shift 2 ;;
    --ref) ref=$2 && shift 2 ;;
    --image-context) image_context=$2 && shift 2 ;;
    --lan-only) lan_only=true && shift ;;
    --allow-lan) allow_lan=true && shift ;;
    -h | --help) usage && exit 0 ;;
    *) usage >&2 && fail "unknown option $1" ;;
  esac
done

((EUID == 0)) || fail 'run this script as root'
[[ -n $ssh_key ]] || { usage >&2 && fail 'give a public SSH key with --ssh-key'; }
# shellcheck source=/dev/null
. /etc/os-release
[[ ${ID:-} == debian && ${VERSION_ID:-} == 13 ]] || fail "this script needs Debian 13, not ${PRETTY_NAME:-an unknown system}"
! systemd-detect-virt --quiet --container || fail 'use a VM, not an LXC container, because boxes share the kernel of their host'

step 'Installing Docker'
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install --yes -qq --no-install-recommends ca-certificates curl docker.io docker-cli docker-buildx git iptables jq nftables openssh-server >/dev/null
ssh-keygen -l -f - <<<"$ssh_key" >/dev/null 2>&1 || fail 'the value of --ssh-key is not a public SSH key'

publish=''
if ! $lan_only; then
  step 'Installing Tailscale'
  curl -fsSL https://pkgs.tailscale.com/stable/debian/trixie.noarmor.gpg -o /usr/share/keyrings/tailscale-archive-keyring.gpg
  curl -fsSL https://pkgs.tailscale.com/stable/debian/trixie.tailscale-keyring.list -o /etc/apt/sources.list.d/tailscale.list
  apt-get update -qq
  apt-get install --yes -qq tailscale >/dev/null
  systemctl enable --quiet --now tailscaled
  if ! tailscale ip -4 >/dev/null 2>&1; then
    if [[ -n $ts_authkey ]]; then tailscale up --auth-key "$ts_authkey"; else tailscale up; fi
  fi
  publish=$(tailscale ip -4 | head -n 1)
fi

step 'Adding the user that Skydocked signs in as'
id "$BOX_USER" >/dev/null 2>&1 || useradd --create-home --shell /bin/bash "$BOX_USER"
usermod --append --groups docker "$BOX_USER"
install -d -m 700 -o "$BOX_USER" -g "$BOX_USER" "/home/$BOX_USER/.ssh"
keys=/home/$BOX_USER/.ssh/authorized_keys
touch "$keys"
grep -qxF "$ssh_key" "$keys" || echo "$ssh_key" >>"$keys"
chown "$BOX_USER:$BOX_USER" "$keys"
chmod 600 "$keys"

step 'Setting the firewall'
install -d /etc/orbit-box
lan_rule='ip daddr { 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16 } drop'
if $allow_lan; then lan_rule=''; fi
# Docker sends the DNS questions of a box to these, and they are often on the home network.
resolvers=$(cat /etc/resolv.conf /run/systemd/resolve/resolv.conf 2>/dev/null | awk '$1 == "nameserver" && $2 ~ /^[0-9.]+$/ && $2 !~ /^127\./ { print $2 }' | sort -u | paste -sd,) || true
dns_rule=${resolvers:+"ip daddr { $resolvers } meta l4proto { tcp, udp } th dport 53 accept"}
# This table stands beside the rules of Docker. A drop in either one is final, so Docker cannot open what is closed here.
cat >/etc/orbit-box/firewall.nft <<NFT
table inet orbit_box
delete table inet orbit_box
table inet orbit_box {
  chain input {
    type filter hook input priority filter; policy drop;
    ct state established,related accept
    ct state invalid drop
    iifname "lo" accept
    iifname { "docker0" } drop
    iifname "br-*" drop
    meta l4proto { icmp, ipv6-icmp } accept
    udp dport { 68, 546 } accept
    udp dport 41641 accept
    iifname "tailscale0" tcp dport 22 accept
    ip saddr { 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16 } tcp dport 22 accept
    ip6 saddr { fc00::/7, fe80::/10 } tcp dport 22 accept
  }
  chain forward {
    type filter hook forward priority filter - 1; policy accept;
    ct state established,related accept
    iifname "docker0" jump from_box
    iifname "br-*" jump from_box
    oifname "docker0" jump to_box
    oifname "br-*" jump to_box
  }
  chain from_box {
    $dns_rule
    ip daddr { 100.64.0.0/10, 169.254.0.0/16 } drop
    ip6 daddr { fc00::/7, fe80::/10 } drop
    $lan_rule
  }
  chain to_box {
    iifname != "tailscale0" drop
  }
}
NFT
cat >/etc/systemd/system/orbit-box-firewall.service <<'UNIT'
[Unit]
Description=Firewall for Skydocked boxes
# Without this the unit waits for basic.target, which waits for the network in a cloud image, and systemd breaks the circle by dropping a job.
DefaultDependencies=no
Before=network-pre.target docker.service
Wants=network-pre.target

[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=/usr/sbin/nft -f /etc/orbit-box/firewall.nft

[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload
systemctl enable --quiet orbit-box-firewall.service
systemctl restart orbit-box-firewall.service

step 'Setting up Docker'
# Docker can start before Tailscale has its address, and a box that cannot bind its address does not start again.
echo 'net.ipv4.ip_nonlocal_bind = 1' >/etc/sysctl.d/60-orbit-box.conf
sysctl --quiet --load /etc/sysctl.d/60-orbit-box.conf
settings=/etc/docker/daemon.json
[[ -s $settings ]] || { install -d /etc/docker && echo '{}' >"$settings"; }
wanted=$(jq --arg publish "$publish" '
  .labels = ((.labels // []) | map(select(startswith("orbit.publish=") | not))) + (if $publish == "" then [] else ["orbit.publish=" + $publish] end)
  | ."log-driver" //= "local"' "$settings")
systemctl enable --quiet docker
if [[ $wanted != "$(jq . "$settings")" ]]; then
  echo "$wanted" >"$settings"
  systemctl restart docker
fi
systemctl start docker

step 'Building the box image (a few minutes)'
docker buildx build --load --tag "$IMAGE" --file "${image_context:+$image_context/}docker/orbit-box-debian13/Dockerfile" "${image_context:-$REPO#$ref}"

address=${publish:-$(ip -4 route get 1.1.1.1 | sed -n 's/.* src \([0-9.]*\).*/\1/p')}
cat <<DONE

This VM is ready for Skydocked boxes.

  1. On the computer that runs Skydocked, check that this works without a password:
       ssh $BOX_USER@$address
  2. In Skydocked, open Settings, Boxes, and attach this host:
       ssh://$BOX_USER@$address

The user $BOX_USER may use Docker, so its SSH key gives full control of this VM. Keep nothing else on it.
DONE
