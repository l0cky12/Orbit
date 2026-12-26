package main

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"net"
	"net/netip"
	"slices"
	"strconv"
	"strings"
	"time"

	"golang.org/x/net/dns/dnsmessage"
	"tailscale.com/ipn/ipnstate"
	"tailscale.com/tailcfg"
)

const dialTimeout = 5 * time.Second

type device struct {
	Name      string       `json:"name"`
	DNSName   string       `json:"dnsName"`
	Addresses []netip.Addr `json:"addresses"`
	OS        string       `json:"os"`
	Online    bool         `json:"online"`
	LastSeen  *time.Time   `json:"lastSeen,omitempty"`
}

func nameOf(peer *ipnstate.PeerStatus) string {
	name, _, _ := strings.Cut(peer.DNSName, ".")
	return cmp.Or(name, peer.HostName)
}

func deviceOf(peer *ipnstate.PeerStatus) device {
	seen := device{
		Name:      nameOf(peer),
		DNSName:   strings.TrimSuffix(peer.DNSName, "."),
		Addresses: peer.TailscaleIPs,
		OS:        peer.OS,
		Online:    peer.Online,
	}
	if !peer.Online && !peer.LastSeen.IsZero() {
		seen.LastSeen = &peer.LastSeen
	}
	return seen
}

type tailnetStatus struct {
	MagicDNS bool     `json:"magicDNS"`
	Health   []string `json:"health"`
	Self     device   `json:"self"`
	Devices  []device `json:"devices"`
}

func (n *node) status(ctx context.Context) (*tailnetStatus, error) {
	status, err := n.client.Status(ctx)
	if err != nil {
		return nil, err
	}
	if status.Self == nil || status.CurrentTailnet == nil {
		return nil, errors.New("this device is not in a tailnet yet")
	}
	devices := make([]device, 0, len(status.Peer))
	for _, peer := range status.Peer {
		devices = append(devices, deviceOf(peer))
	}
	slices.SortFunc(devices, func(a, b device) int { return cmp.Compare(a.DNSName, b.DNSName) })
	return &tailnetStatus{
		MagicDNS: status.CurrentTailnet.MagicDNSEnabled,
		Health:   append([]string{}, status.Health...),
		Self:     deviceOf(status.Self),
		Devices:  devices,
	}, nil
}

// find knows only the devices of the tailnet, so check_host and ping cannot reach a host outside it. It gives the address to use: the one that was asked for, or the first one of a name.
func (n *node) find(ctx context.Context, host string) (device, netip.Addr, error) {
	status, err := n.status(ctx)
	if err != nil {
		return device{}, netip.Addr{}, err
	}
	wanted := strings.ToLower(strings.TrimSuffix(strings.TrimSpace(host), "."))
	address, _ := netip.ParseAddr(wanted)
	for _, each := range append(status.Devices, status.Self) {
		if slices.Contains(each.Addresses, address) {
			return each, address, nil
		}
		if wanted == strings.ToLower(each.Name) || wanted == strings.ToLower(each.DNSName) {
			if len(each.Addresses) == 0 {
				return device{}, netip.Addr{}, fmt.Errorf("%s has no Tailscale address", each.Name)
			}
			return each, each.Addresses[0], nil
		}
	}
	return device{}, netip.Addr{}, fmt.Errorf("there is no device %q in this tailnet", host)
}

type hostParams struct {
	Host string `json:"host"`
	Port uint16 `json:"port"`
}

type reach struct {
	Device    device  `json:"device"`
	Port      uint16  `json:"port,omitempty"`
	Reachable bool    `json:"reachable"`
	LatencyMs float64 `json:"latencyMs,omitempty"`
	Path      string  `json:"path,omitempty"`
	Error     string  `json:"error,omitempty"`
}

func (n *node) checkHost(ctx context.Context, asked hostParams) (reach, error) {
	if asked.Port == 0 {
		return n.ping(ctx, asked)
	}
	found, address, err := n.find(ctx, asked.Host)
	if err != nil {
		return reach{}, err
	}
	ctx, cancel := context.WithTimeout(ctx, dialTimeout)
	defer cancel()
	began := time.Now()
	conn, err := n.server.Dial(ctx, "tcp", net.JoinHostPort(address.String(), strconv.Itoa(int(asked.Port))))
	if err != nil {
		return reach{Device: found, Port: asked.Port, Error: err.Error()}, nil
	}
	conn.Close()
	return reach{Device: found, Port: asked.Port, Reachable: true, LatencyMs: millis(time.Since(began))}, nil
}

func (n *node) ping(ctx context.Context, asked hostParams) (reach, error) {
	found, address, err := n.find(ctx, asked.Host)
	if err != nil {
		return reach{}, err
	}
	ctx, cancel := context.WithTimeout(ctx, dialTimeout)
	defer cancel()
	pong, err := n.client.Ping(ctx, address, tailcfg.PingDisco)
	if err != nil {
		if ctx.Err() != nil {
			err = errors.New("the device did not answer in time")
		}
		return reach{Device: found, Error: err.Error()}, nil
	}
	if pong.Err != "" {
		return reach{Device: found, Error: pong.Err}, nil
	}
	return reach{
		Device:    found,
		Reachable: true,
		LatencyMs: millis(time.Duration(pong.LatencySeconds * float64(time.Second))),
		Path:      pathOf(pong),
	}, nil
}

func pathOf(pong *ipnstate.PingResult) string {
	if pong.Endpoint != "" {
		return "direct"
	}
	if pong.PeerRelay != "" {
		return "peer relay"
	}
	return "DERP relay " + pong.DERPRegionCode
}

func millis(d time.Duration) float64 { return float64(d.Microseconds()) / 1000 }

type dnsParams struct {
	Name string `json:"name"`
	Type string `json:"type"`
}

type dnsAnswer struct {
	Name    string   `json:"name"`
	Type    string   `json:"type"`
	Code    string   `json:"code"`
	Answers []string `json:"answers"`
}

func (n *node) queryDNS(ctx context.Context, asked dnsParams) (*dnsAnswer, error) {
	raw, _, err := n.client.QueryDNS(ctx, asked.Name, asked.Type)
	if err != nil {
		return nil, err
	}
	var message dnsmessage.Message
	if err := message.Unpack(raw); err != nil {
		return nil, fmt.Errorf("could not read the DNS answer: %w", err)
	}
	answers := make([]string, 0, len(message.Answers))
	for _, each := range message.Answers {
		answers = append(answers, textOf(each.Body))
	}
	return &dnsAnswer{
		Name:    asked.Name,
		Type:    asked.Type,
		Code:    strings.TrimPrefix(message.RCode.String(), "RCode"),
		Answers: answers,
	}, nil
}

func textOf(body dnsmessage.ResourceBody) string {
	switch body := body.(type) {
	case *dnsmessage.AResource:
		return netip.AddrFrom4(body.A).String()
	case *dnsmessage.AAAAResource:
		return netip.AddrFrom16(body.AAAA).String()
	case *dnsmessage.CNAMEResource:
		return body.CNAME.String()
	case *dnsmessage.PTRResource:
		return body.PTR.String()
	case *dnsmessage.NSResource:
		return body.NS.String()
	case *dnsmessage.MXResource:
		return fmt.Sprintf("%d %s", body.Pref, body.MX)
	case *dnsmessage.SRVResource:
		return fmt.Sprintf("%d %d %d %s", body.Priority, body.Weight, body.Port, body.Target)
	case *dnsmessage.TXTResource:
		return strings.Join(body.TXT, "")
	}
	return body.GoString()
}
