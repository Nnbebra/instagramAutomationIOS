#!/usr/bin/env bash
# FarmGateway (B1) — Ubuntu Server nftables Air-Gap & Leak Kill-Switch Controller
# Usage:
#   setup-gateway.sh init
#   setup-gateway.sh blackhole [device_ip]
#   setup-gateway.sh unblock [device_ip]
#   setup-gateway.sh status [device_ip]

set -euo pipefail

ACTION="${1:-status}"
DEVICE_IP="${2:-192.168.1.36}"
WAN_IFACE="${WAN_IFACE:-wlp2s0b1}"

ensure_docker_forward() {
  sudo -n sysctl -w net.ipv4.ip_forward=1 >/dev/null 2>&1 || true
  sudo -n iptables -C DOCKER-USER -s 192.168.1.0/24 -j ACCEPT 2>/dev/null || sudo -n iptables -I DOCKER-USER 1 -s 192.168.1.0/24 -j ACCEPT 2>/dev/null || true
  sudo -n iptables -C DOCKER-USER -d 192.168.1.0/24 -j ACCEPT 2>/dev/null || sudo -n iptables -I DOCKER-USER 1 -d 192.168.1.0/24 -j ACCEPT 2>/dev/null || true
}

ensure_table() {
  ensure_docker_forward

  sudo -n nft -f - <<EOF
table inet farm_gateway
delete table inet farm_gateway
table inet farm_gateway {
  set blackholed_devices {
    type ipv4_addr
  }

  set protected_devices {
    type ipv4_addr
    elements = { 192.168.1.36, 192.168.1.39 }
  }

  # Meta / Instagram AS32934 IPv4 prefixes — any direct (un-encapsulated) packet
  # from a protected iPhone to Meta is dropped before reaching the residential ISP router.
  set meta_as32934_prefixes {
    type ipv4_addr
    flags interval
    elements = {
      31.13.24.0/21,
      31.13.64.0/18,
      66.220.144.0/20,
      69.63.176.0/20,
      69.171.224.0/19,
      129.134.0.0/16,
      157.240.0.0/16,
      173.252.64.0/18,
      185.60.216.0/22,
      204.15.20.0/22
    }
  }

  chain forward {
    type filter hook forward priority filter - 10; policy accept;
    # 1. Drop all IPv6 forwarding from farm devices to prevent IPv6 residential bypass
    meta nfproto ipv6 counter drop
    # 2. Drop all packets from devices currently in the air-gap blackhole set (during swap)
    ip saddr @blackholed_devices counter drop
    ip daddr @blackholed_devices counter drop
    # 3. Drop direct (non-VPN) traffic from protected iPhones to Meta AS32934 prefixes
    ip saddr @protected_devices ip daddr @meta_as32934_prefixes counter drop
    # 4. Count allowed forwarded packets from protected iPhones
    ip saddr @protected_devices counter accept
  }

  chain postrouting {
    type nat hook postrouting priority srcnat; policy accept;
    ip saddr 192.168.1.0/24 oifname != "lo" masquerade
  }
}
EOF
}

ensure_docker_forward

case "$ACTION" in
  init)
    ensure_table
    echo "{\"ok\":true,\"action\":\"init\"}"
    ;;
  blackhole)
    if ! sudo -n nft list table inet farm_gateway >/dev/null 2>&1; then
      ensure_table
    fi
    sudo -n nft add element inet farm_gateway blackholed_devices "{ $DEVICE_IP }" 2>/dev/null || true
    # Flush conntrack state for the device so active TCP/QUIC sockets cannot linger
    sudo -n conntrack -D -s "$DEVICE_IP" >/dev/null 2>&1 || true
    sudo -n conntrack -D -d "$DEVICE_IP" >/dev/null 2>&1 || true
    echo "{\"ok\":true,\"action\":\"blackhole\",\"deviceIp\":\"$DEVICE_IP\",\"blackholed\":true}"
    ;;
  unblock)
    if ! sudo -n nft list table inet farm_gateway >/dev/null 2>&1; then
      ensure_table
    fi
    sudo -n nft delete element inet farm_gateway blackholed_devices "{ $DEVICE_IP }" 2>/dev/null || true
    echo "{\"ok\":true,\"action\":\"unblock\",\"deviceIp\":\"$DEVICE_IP\",\"blackholed\":false}"
    ;;
  status)
    if ! sudo -n nft list table inet farm_gateway >/dev/null 2>&1; then
      ensure_table
    fi
    SET_OUT="$(sudo -n nft list set inet farm_gateway blackholed_devices 2>/dev/null || true)"
    if echo "$SET_OUT" | grep -qF "$DEVICE_IP"; then
      BLACKHOLED="true"
    else
      BLACKHOLED="false"
    fi
    IP_FWD="$(cat /proc/sys/net/ipv4/ip_forward)"
    echo "{\"ok\":true,\"ipForward\":$IP_FWD,\"deviceIp\":\"$DEVICE_IP\",\"blackholed\":$BLACKHOLED}"
    ;;
  *)
    echo "{\"ok\":false,\"error\":\"Unknown action: $ACTION\"}"
    exit 1
    ;;
esac
