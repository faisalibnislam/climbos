#!/bin/sh
# Closes private networks to everything on this machine, then starts the runner without root.
# Browsers here open websites that strangers choose. The proxy in src/net.ts refuses private addresses, but WebKit can skip a
# proxy, so the kernel refuses them too. The runner doesn't start when a rule can't be set.
set -eu
for tables in iptables ip6tables; do
  $tables -A OUTPUT -o lo -j ACCEPT
  $tables -A OUTPUT -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT
  $tables -A OUTPUT -p udp --dport 53 -j ACCEPT
  $tables -A OUTPUT -p tcp --dport 53 -j ACCEPT
done
# IPv6 finds its router and the DNS server with these. Only the kernel sends them, and without them every lookup stops.
for type in router-solicitation neighbour-solicitation neighbour-advertisement; do
  ip6tables -A OUTPUT -p icmpv6 --icmpv6-type "$type" -j ACCEPT
done
for range in 0.0.0.0/8 10.0.0.0/8 100.64.0.0/10 127.0.0.0/8 169.254.0.0/16 172.16.0.0/12 192.0.0.0/24 192.168.0.0/16 198.18.0.0/15 224.0.0.0/4 240.0.0.0/4; do
  iptables -A OUTPUT -d "$range" -j REJECT
done
for range in fc00::/7 fe80::/10 ::ffff:0:0/96 64:ff9b::/96 ff00::/8; do
  ip6tables -A OUTPUT -d "$range" -j REJECT
done
exec setpriv --reuid=pwuser --regid=pwuser --init-groups --no-new-privs env HOME=/home/pwuser node --import tsx src/server.ts
