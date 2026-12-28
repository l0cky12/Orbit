use std::{
    io,
    net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr},
    ptr,
    time::Duration,
};

use futures_util::stream;
use reqwest::{Client, Method, RequestBuilder, StatusCode};
use serde::Deserialize;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpStream, lookup_host},
    task::JoinSet,
    time::{Instant, sleep, timeout},
};
use uuid::Uuid;

use crate::agentd::{Endpoint, http_client};

const CONNECT_TIMEOUT: Duration = Duration::from_secs(8);

#[derive(Deserialize)]
struct Connection {
    id: String,
    host: String,
    port: u16,
}

fn request(endpoint: &Endpoint, http: &Client, method: Method, path: &str) -> io::Result<RequestBuilder> {
    endpoint.request(http, method, path).map_err(io::Error::other)
}

pub(crate) async fn serve(endpoint: Endpoint) {
    let http = http_client();
    let path = format!("/v1/home/egress/{}", Uuid::new_v4());
    let mut connections = JoinSet::new();
    loop {
        while connections.try_join_next().is_some() {}
        let started = Instant::now();
        let poll = async {
            let response = request(&endpoint, &http, Method::GET, &format!("{path}/next"))?.timeout(Duration::from_secs(20)).send().await?;
            match response.status() {
                StatusCode::NOT_FOUND => sleep(Duration::from_secs(60)).await,
                StatusCode::NO_CONTENT if started.elapsed() < Duration::from_secs(1) => sleep(Duration::from_secs(10)).await,
                _ => {}
            }
            Ok::<_, Box<dyn std::error::Error + Send + Sync>>(if response.status() == StatusCode::OK {
                Some(response.json::<Connection>().await?)
            } else {
                None
            })
        };
        if let Ok(Some(connection)) = poll.await {
            if connections.len() < 32 && Uuid::parse_str(&connection.id).is_ok() {
                let endpoint = endpoint.clone();
                let http = http.clone();
                let path = format!("{path}/{}", connection.id);
                connections.spawn(async move {
                    let _ = relay(&endpoint, &http, &path, connection).await;
                    if let Ok(close) = request(&endpoint, &http, Method::DELETE, &path) {
                        let _ = close.timeout(CONNECT_TIMEOUT).send().await;
                    }
                });
            }
        } else if started.elapsed() < Duration::from_secs(2) {
            sleep(Duration::from_secs(2)).await;
        }
    }
}

async fn relay(
    endpoint: &Endpoint,
    http: &Client,
    path: &str,
    connection: Connection,
) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    let (read, mut write) = timeout(CONNECT_TIMEOUT, dial(connection)).await??.into_split();
    let upload = stream::try_unfold(read, |mut read| async move {
        let mut bytes = vec![0; 16 * 1024];
        let length = read.read(&mut bytes).await?;
        bytes.truncate(length);
        Ok::<_, io::Error>((length > 0).then_some((bytes, read)))
    });
    let sending = async {
        request(endpoint, http, Method::POST, path)?.body(reqwest::Body::wrap_stream(upload)).send().await?.error_for_status()?;
        Ok::<_, Box<dyn std::error::Error + Send + Sync>>(())
    };
    let receiving = async {
        let mut response = request(endpoint, http, Method::GET, path)?.send().await?.error_for_status()?;
        while let Some(bytes) = response.chunk().await? {
            write.write_all(&bytes).await?;
        }
        write.shutdown().await?;
        Ok::<_, Box<dyn std::error::Error + Send + Sync>>(())
    };
    tokio::try_join!(sending, receiving)?;
    Ok(())
}

async fn dial(connection: Connection) -> io::Result<TcpStream> {
    if connection.host.is_empty() || connection.host.len() > 253 || connection.port == 0 {
        return Err(io::Error::other("Invalid public destination"));
    }
    let addresses: Vec<SocketAddr> = match connection.host.parse::<IpAddr>() {
        Ok(address) => vec![SocketAddr::new(address, connection.port)],
        Err(_) => {
            let host = connection.host.trim_end_matches('.').to_ascii_lowercase();
            if !host.contains('.') || [".local", ".localhost", ".internal", ".home.arpa"].iter().any(|suffix| host.ends_with(suffix)) {
                return Err(io::Error::other("Destination must use a public DNS name"));
            }
            // An absolute name prevents the system resolver from trying local search suffixes.
            let absolute = format!("{host}.");
            lookup_host((absolute.as_str(), connection.port)).await?.collect()
        }
    };
    let local = local_networks()?;
    if addresses.is_empty() || !addresses.iter().all(|address| public(address.ip()) && !on_local_network(address.ip(), &local)) {
        return Err(io::Error::other("Destination is outside the public internet"));
    }
    TcpStream::connect(addresses.as_slice()).await
}

fn public(address: IpAddr) -> bool {
    match address {
        IpAddr::V4(ip) => !matches!(
            ip.octets(),
            [0 | 10 | 127 | 224..=255, ..]
                | [100, 64..=127, ..]
                | [169, 254, ..]
                | [172, 16..=31, ..]
                | [192, 0, 0 | 2, _]
                | [192, 88, 99, _]
                | [192, 168, ..]
                | [198, 18 | 19, ..]
                | [198, 51, 100, _]
                | [203, 0, 113, _]
        ),
        IpAddr::V6(ip) => {
            let [a, b, ..] = ip.segments();
            a & 0xe000 == 0x2000 && !(a == 0x2001 && (b < 0x0200 || b == 0x0db8)) && a != 0x2002 && a != 0x3fff
        }
    }
}

fn on_local_network(ip: IpAddr, networks: &[(IpAddr, IpAddr)]) -> bool {
    networks.iter().any(|(network, mask)| match (ip, network, mask) {
        (IpAddr::V4(ip), IpAddr::V4(network), IpAddr::V4(mask)) => ip.to_bits() & mask.to_bits() == network.to_bits() & mask.to_bits(),
        (IpAddr::V6(ip), IpAddr::V6(network), IpAddr::V6(mask)) => ip.to_bits() & mask.to_bits() == network.to_bits() & mask.to_bits(),
        _ => false,
    })
}

fn local_networks() -> io::Result<Vec<(IpAddr, IpAddr)>> {
    let mut interfaces = ptr::null_mut();
    // getifaddrs owns the list until freeifaddrs. Each address is read using its native family.
    unsafe {
        if libc::getifaddrs(&mut interfaces) != 0 {
            return Err(io::Error::last_os_error());
        }
        let mut cursor = interfaces;
        let mut networks = Vec::new();
        while let Some(item) = cursor.as_ref() {
            let address = ip_of(item.ifa_addr);
            if let Some(address) = address {
                let mask = ip_of(item.ifa_netmask).ok_or_else(|| io::Error::other("Missing interface netmask"));
                match mask {
                    Ok(mask) => networks.push((address, mask)),
                    Err(error) => {
                        libc::freeifaddrs(interfaces);
                        return Err(error);
                    }
                }
            }
            cursor = item.ifa_next;
        }
        libc::freeifaddrs(interfaces);
        Ok(networks)
    }
}

unsafe fn ip_of(socket: *const libc::sockaddr) -> Option<IpAddr> {
    unsafe {
        match socket.as_ref()?.sa_family as i32 {
            libc::AF_INET => Some(Ipv4Addr::from((*socket.cast::<libc::sockaddr_in>()).sin_addr.s_addr.to_ne_bytes()).into()),
            libc::AF_INET6 => Some(Ipv6Addr::from((*socket.cast::<libc::sockaddr_in6>()).sin6_addr.s6_addr).into()),
            _ => None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_public_addresses_and_rejects_special_ranges() {
        for address in ["1.1.1.1", "2606:4700::1111"] {
            assert!(public(address.parse().unwrap()), "{address}");
        }
        for address in
            ["127.0.0.1", "100.64.1.2", "169.254.169.254", "192.168.1.1", "::1", "::ffff:127.0.0.1", "fc00::1", "fe80::1", "2002:7f00:1::"]
        {
            assert!(!public(address.parse().unwrap()), "{address}");
        }
    }

    #[test]
    fn excludes_local_subnets_even_when_they_use_public_addresses() {
        let networks = [
            ("8.8.8.8".parse().unwrap(), "255.255.255.0".parse().unwrap()),
            ("2606:4700:1::1".parse().unwrap(), "ffff:ffff:ffff:ffff::".parse().unwrap()),
        ];
        assert!(on_local_network("8.8.8.20".parse().unwrap(), &networks));
        assert!(on_local_network("2606:4700:1::2".parse().unwrap(), &networks));
        assert!(!on_local_network("8.8.4.4".parse().unwrap(), &networks));
    }
}
