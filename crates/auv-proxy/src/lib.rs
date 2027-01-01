pub mod ai_client;
pub mod lan_push;
pub mod proxy;

pub use ai_client::{
    build_webpki_only_rustls_config, is_local_or_private_lan_host,
    resolve_strict_ai_chat_endpoint, StrictAiHttpClient,
};
pub use lan_push::{
    detect_lan_ipv4, spawn_lan_ai_search_push, spawn_lan_config_push, LanAiSearchCallback,
    LanAiSearchCandidateView, LanAiSearchEvent, LanAiSearchHandle, LanAiSearchStatus,
    LanConfigPushHandle, LanPushCallback, LanPushPayload,
};
pub use proxy::{
    build_proxied_url, build_proxied_url_with_extra, create_proxy_router,
    create_proxy_router_with_profile, sort_addrs_ipv4_first, spawn_local_proxy,
    spawn_local_proxy_with_profile, Ipv4FirstDnsResolver, ProxyHandle, ProxyProfile,
    ProxyProfileConfig, ProxyQuery, ProxyState, ProxyStats, ProxyUrlOptions,
};
