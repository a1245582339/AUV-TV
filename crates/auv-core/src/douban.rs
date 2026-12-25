use crate::error::{AuvError, AuvResult};
use crate::http::{HttpRequest, HttpTransport};
use crate::model::{CategoryPayload, HomePayload, TvBoxSite, VodCategory, VodDetail, VodItem};
use percent_encoding::{percent_decode_str, utf8_percent_encode, NON_ALPHANUMERIC};
use serde::Deserialize;
use url::Url;

const DOUBAN_SEARCH_API: &str = "https://movie.douban.com/j/search_subjects";
const BROWSER_UA: &str = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

struct DoubanCat {
    id: &'static str,
    name: &'static str,
    media_type: &'static str,
    tag: &'static str,
}

const DOUBAN_CATEGORIES: &[DoubanCat] = &[
    DoubanCat { id: "hot_movie", name: "热门电影", media_type: "movie", tag: "热门" },
    DoubanCat { id: "hot_tv", name: "热门剧集", media_type: "tv", tag: "热门" },
    DoubanCat { id: "cn_tv", name: "国产剧", media_type: "tv", tag: "国产剧" },
    DoubanCat { id: "variety", name: "热门综艺", media_type: "tv", tag: "综艺" },
    DoubanCat { id: "anime", name: "日本动画", media_type: "tv", tag: "日本动画" },
    DoubanCat { id: "us_tv", name: "美剧", media_type: "tv", tag: "美剧" },
    DoubanCat { id: "kr_tv", name: "韩剧", media_type: "tv", tag: "韩剧" },
    DoubanCat { id: "top_movie", name: "豆瓣高分", media_type: "movie", tag: "豆瓣高分" },
    DoubanCat { id: "scifi", name: "科幻动作", media_type: "movie", tag: "科幻" },
];

#[derive(Debug, Deserialize)]
struct DoubanResp {
    subjects: Option<Vec<DoubanSubject>>,
}

#[derive(Debug, Deserialize)]
struct DoubanSubject {
    id: String,
    title: String,
    #[serde(default)]
    rate: String,
    #[serde(default)]
    cover: String,
    #[serde(default)]
    episodes_info: String,
    #[serde(default)]
    is_new: bool,
}

async fn fetch_douban_tag_subjects(
    transport: &dyn HttpTransport,
    media_type: &str,
    tag: &str,
    page: u32,
    site: &TvBoxSite,
) -> AuvResult<Vec<VodItem>> {
    let page_limit = 24u32;
    let page_start = page.saturating_sub(1) * page_limit;
    let mut u = Url::parse(DOUBAN_SEARCH_API).map_err(|e| AuvError::Parse(e.to_string()))?;
    u.query_pairs_mut()
        .append_pair("type", media_type)
        .append_pair("tag", tag)
        .append_pair("sort", "recommend")
        .append_pair("page_limit", &page_limit.to_string())
        .append_pair("page_start", &page_start.to_string());

    let mut req = HttpRequest::get(u.to_string());
    req.ua = Some(BROWSER_UA.to_string());
    req.referer = Some("https://movie.douban.com/".to_string());

    let res = transport.send(req).await?;
    if !res.is_ok() {
        return Err(AuvError::Network(format!(
            "豆瓣榜单请求返回 HTTP {}",
            res.status
        )));
    }
    let parsed: DoubanResp = res.json()?;
    let items = parsed
        .subjects
        .unwrap_or_default()
        .into_iter()
        .map(|sub| {
            let mut remarks_parts = Vec::new();
            if !sub.rate.is_empty() {
                remarks_parts.push(format!("豆瓣 {}", sub.rate));
            }
            if !sub.episodes_info.is_empty() {
                remarks_parts.push(sub.episodes_info);
            } else if sub.is_new {
                remarks_parts.push("新片".to_string());
            }
            let enc_title = utf8_percent_encode(&sub.title, NON_ALPHANUMERIC).to_string();
            VodItem {
                vod_id: format!("msearch::{}::{}", sub.id, enc_title),
                vod_name: sub.title,
                vod_pic: sub.cover,
                vod_remarks: Some(if remarks_parts.is_empty() {
                    "热播推荐".to_string()
                } else {
                    remarks_parts.join(" · ")
                }),
                vod_year: None,
                vod_score: if sub.rate.is_empty() {
                    None
                } else {
                    Some(sub.rate)
                },
                vod_tag: None,
                site_key: site.key.clone(),
                site_name: site.name.clone(),
                is_meta_search: true,
            }
        })
        .collect();
    Ok(items)
}

pub async fn douban_home(transport: &dyn HttpTransport, site: &TvBoxSite) -> AuvResult<HomePayload> {
    let categories = DOUBAN_CATEGORIES
        .iter()
        .map(|c| VodCategory {
            type_id: c.id.to_string(),
            type_name: c.name.to_string(),
        })
        .collect();

    let (movies_res, dramas_res) = tokio::join!(
        fetch_douban_tag_subjects(transport, "movie", "热门", 1, site),
        fetch_douban_tag_subjects(transport, "tv", "热门", 1, site),
    );
    let movies = movies_res.unwrap_or_default();
    let dramas = dramas_res.unwrap_or_default();

    let mut recommend = Vec::new();
    let max_len = movies.len().max(dramas.len());
    for i in 0..max_len {
        if recommend.len() >= 30 {
            break;
        }
        if let Some(d) = dramas.get(i) {
            recommend.push(d.clone());
        }
        if recommend.len() >= 30 {
            break;
        }
        if let Some(m) = movies.get(i) {
            recommend.push(m.clone());
        }
    }

    Ok(HomePayload {
        categories,
        recommend,
    })
}

pub async fn douban_category(
    transport: &dyn HttpTransport,
    site: &TvBoxSite,
    tid: &str,
    page: u32,
) -> AuvResult<CategoryPayload> {
    let matched = DOUBAN_CATEGORIES
        .iter()
        .find(|c| c.id == tid)
        .unwrap_or(&DOUBAN_CATEGORIES[0]);
    let list =
        fetch_douban_tag_subjects(transport, matched.media_type, matched.tag, page, site).await?;
    let page_count = if list.len() >= 20 { page + 1 } else { page };
    Ok(CategoryPayload {
        list,
        page,
        page_count,
    })
}

pub fn build_douban_meta_placeholder_detail(site: &TvBoxSite, vod_id: &str) -> VodDetail {
    let parts: Vec<&str> = vod_id.split("::").collect();
    let title = parts
        .get(2)
        .map(|raw| percent_decode_str(raw).decode_utf8_lossy().into_owned())
        .unwrap_or_else(|| vod_id.to_string());
    VodDetail {
        vod_id: vod_id.to_string(),
        vod_name: title,
        vod_pic: String::new(),
        site_key: site.key.clone(),
        site_name: site.name.clone(),
        ..Default::default()
    }
}
