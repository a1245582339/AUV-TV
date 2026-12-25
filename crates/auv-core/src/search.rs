use crate::model::VodItem;
use regex::Regex;
use std::collections::HashMap;
use std::sync::OnceLock;

const SIMP_CHARS: &str = "们这个来国时会说过现还后经发对开关门问间见觉学实样应该让认识话语读书笔记词议论试课讲谁请谢谈译证评诉询详误谣谓爱万与丑专业丛东丝丢两严丧临为丽举义乌乐乔习乡买乱争亏亚产亩亲亿仅从仑仓仪价众优伟传伤伦伪体余侠侣侥侦侧侨侬俦俨俩俪俭债倾偿储儿兑党兰兴兹养兽内冈册写军农冯冲决况冻净凄准凉减凑凛几凤凭凯击划刘则刚创删别刹剑剥剧劝办务动励劲劳势勋华协单卖卫却卷厂厅历厉压厌厕厢厦厨县参双变叙叠叶号叹吁吓吕吗吨听启吴呕呗员呛呜咏咙响哑哗哟唠唤啧啸喷嘘嘱嚣团园围图圆圣场坏块坚坛坝坞坟坠垄垦垫堕墙壮声壳壶处备复够头夸夹夺奋奖奥妆妇妈妩姗娄娅娆娇娱娴婴婵婶嬷孙孪宁宝宠审宪宫宽宾寝寻导寿将尔尘尝尧尸层屉届属屡屿岁岂岗岚岛岭岳峡峥峦巅巩币帅师帐帘帜带帧帮幂并广庄庆庐库庙庞废异弃张弥弯弹强归当录彦彻径忆忧怀态怂怅怆怜总恋恒恳恶恸恺恻恼悦悬悯惊惧惨惩惫惬惭惮惯愤愿慑懒戏战户扑执扩扫扬扰抚抛抠抢护报担拟拢拣拥拦拧拨择挂挚挟挠挡挣挤挥损捡换捣据掳掷掸揽搁搂搅携摄摆摇摊撑撵攒敌敛数斋斗斩断无旧旷昼显晋晒晓晔晕晖暂暧术机杀杂权杆条杨杰极构枢枣枪枫枭柜柠栈栋栏树栖样核根格栽桀桂桃桅框案桌桐桑桓桔桠桢档桥桦桨桩梦检棂椁椭楼榄榈槛槟横樱橱橹欢欧歼殁殇残殒殡殴毁毕毙毡气氢汇汉污汤汹沟没沥沦沧沪泞注泪泷泸泻泼泽泾洁洒洼浅浆浇浊测济浏浑浓浔涛涝涞涟涡涣涤润涧涨涩淀渊渍渐渔渗温游湾湿溃溅滚滞满滢滤滥滦滨滩漓潇潋潍澜濒灏灭灯灵灾灿炉炖炜点炼炽烁烂烃烛烟烦烧烨烩烫烬热焕焖爷牵牺犊状犹狈狞独狭狮狰狱猎猪猫献獭玛玮环玺珐珑珲琏琐琼瑶瑷璎瓒瓮电画畅畴疗疟疡疮疯痉痒痨痪痫痴瘪瘫瘾癞癣癫皑皱盏盐监盖盗盘睁睐睑瞒瞩矫矶矾矿码砖砚砺砾础硕确碍碱礼祯祷祸禀禄禅离秃秆种积称秽税稳穷窃窍窜窝窥窦竖竞笃笋笼筑筛筝筹签简箓箩箫篓篮篱籁类粤粪粮紧纠红纣纤约级纪纫纬纯纱纲纳纵纶纷纸纹纺纽纾线练组绅细织终绉绊绍绎绑绒结绕绘给绚绛络绝绞统绢绣绥绦继绩绪绫续绮绯绰绳维绵绶绷绸绺绻综绽绾绿缀缁缂缃缄缅缆缇缈缉缎缑缓缔缕编缘缚缜缝缟缠缢缣缤缥缦缨缩缪缫缬缭缮缯缰缱缴罂网罗罚罢羁翘耸耻聂聋职联聩聪肃肠肤肮肾肿胀胁胆胜胧胪胫脉脍脏脐脑脓脚脱脸腊腌腻腾舆舍舰舱艰艳艺节芜芦苍苏苹范茎茧荆荐荚荞荟荠荡荣荤荧荨荫药莅莱莲莳获莹莺萝萤营萦萧萨葱蒋蒌蓝蓟蓦蔷蔺蔼蕴藓虏虑虚虫虽虾蚀蚁蚂蚕蛊蛎蛮蛰蜕蜗蜡蝇蝉衅衔补衬衮袄袜装裆裤褛褴观规觅视览觊觎觐觑誉誊计订讣讥讨讪训讯讳讴讶讷许讹讼讽设访诀证诂诃评诅识诈诉诊诋诌词诏译诒诓诔试诖诗诘诙诚诛诜话诞诟诠诡询诣诤该详诧诨诩诫诬语诮误诰诱诲诳说诵请诸诹诺读诽课诿谀谁谂调谄谅谆谈谊谋谌谍谎谏谐谑谒谓谔谕谖谗谘谙谚谛谜谝谟谠谡谢谣谤谥谦谧谨谩谪谬谭谮谯谰谱谲谳谴谵谶贝贞负贡财责贤败账货质贩贪贫贬购贮贯贰贱贲贴贵贷贸费贺贻贼贽贾贿赁赂赃资赅赈赉赊赋赌赎赏赐赔赖赘赚赛赜赝赞赠赡赢赣赵赶趋跃践跷跻踊踌踪蹑蹒蹰蹿躏躯车轧轨轩轫转轭轮软轰轱轲轳轴轶轸轺轻轼载轿较辄辅辆辇辈辉辊辍辎辏辐辑输辔辕辖辗辘辙辞辩辫边辽达迁迈运进远违连迟迹适选逊递逻遗遥邓邮邹邺邻郑郸酝酿释里鉴銮针钉钊钓钗钙钛钝钞钟钠钡钢钣钤钥钦钧钨钩钮钯钰钱钲钳钴钵钺钻钼钽钾钿铀铁铂铃铄铅铆铈铉铊铋铌铍铎铐铑铒铕铖铗铘铙铛铜铝铟铠铡铢铣铤铧铨铩铪铫铬铭铮铯铰铱铲铳铵银铷铸铹铺铼铽链铿销锁锂锃锄锅锆锇锈锉锋锌锏锐锑锒锓锔锕锖锗错锚锛锝锞锟锡锢锣锤锥锦锨锩锫锭键锯锰锱锲锴锵锶锷锹锻锾镀镁镂镇镉镊镌镍镏镐镑镒镓镔镖镗镘镙镛镜镝镞镟镡镣镥镦镧镨镪镫镬镭镯镰镱镲镳镶长门闪闫闭问闯闰闱闲闳间闵闷闸闹闺闻闼闽闾阀阁阂阃阄阅阆阈阉阊阋阍阎阏阐阑阒阔阕阖阗阙阚队阳阴阵阶际陆陇陈陉陕陨险随隐隶隽难雏雳雾霁霉霭靓静面鞑鞯韦韧韩韫韬韵页顶顷顸项顺须顼顽顾顿颀颁颂颃预颅领颇颈颉颊颌颍颏颐频颓颔颖颗题颙颚颛颜额颞颟颠颡颢颤颦颧风飏飑飒飓飕飘飙飞飨饥饧饨饩饪饫饬饭饮饯饰饱饲饴饵饶饷饺饼饽饿馀馁馄馅馆馈馊馋馍馏馐馑馒馓馔馕马驭驮驯驰驱驳驴驶驷驸驹驺驻驼驽驾驿骀骁骂骄骅骆骇骈骊骋验骏骐骑骒骓骖骗骘骚骛骜骝骞骟骠骡骢骣骤骥骧髅髋髌鬓魇魉鱼鱿鲁鲂鲅鲆鲇鲈鲋鲍鲎鲐鲑鲔鲕贼鲚鲛鲜鲞鲟鲠鲡鲢鲣鲤鲥鲦鲧鲨鲩鲫鲭鲮鲰鲱鲲鲳鲴鲵鲶鲷鲸鲹鲻鲼鲽鳄鳅鳇鳉鳊鳌鳍鳎鳏鳐鳓鳔鳕鳖鳗鳙鳜鳝鳞鳟鳢鸟鸠鸡鸢鸣鸥鸦鸨鸩鸪鸫鸬鸭鸮鸯鸰鸱鸲鸳鸵鸶鸷鸸鸹鸺鸽鸾鸿鹂鹃鹄鹅鹇鹈鹉鹊鹌鹎鹏鹑鹕鹗鹘鹚鹛鹜鹞鹟鹤鹦鹧鹩鹪鹫鹬鹭鹰鹳麦麸黄黉黩黪黾鼋鼍鼹齐齑齿龀龃龄龅龆龇龈龉龊龋龌龙龚龛龟";
const TRAD_CHARS: &str = "們這個來國時會說過現還後經發對開關門問間見覺學實樣應該讓認識話語讀書筆記詞議論試課講誰請謝談譯證評訴詢詳誤謠謂愛萬與醜專業叢東絲丟兩嚴喪臨為麗舉義烏樂喬習鄉買亂爭虧亞產畝親億僅從侖倉儀價眾優偉傳傷倫偽體餘俠侶僥偵側僑儂儔儼倆儷儉債傾償儲兒兌黨蘭興茲養獸內岡冊寫軍農馮沖決況凍淨凄準涼減湊凜幾鳳憑凱擊劃劉則剛創刪別剎劍剝劇勸辦務動勵勁勞勢勛華協單賣衛卻卷廠廳歷厲壓厭廁廂廈廚縣參雙變敘疊葉號嘆吁嚇呂嗎噸聽啟吳嘔唄員嗆嗚詠嚨響啞嘩喲嘮喚嘖嘯噴噓囑囂團園圍圖圓聖場壞塊堅壇壩塢墳墜壟墾墊墮牆壯聲殼壺處備復夠頭誇夾奪奮獎奧妝婦媽嫵姍婁婭嬈嬌娛嫻嬰嬋嬸嬤孫孿寧寶寵審憲宮寬賓寢尋導壽將爾塵嘗堯屍層屜屆屬屢嶼歲豈崗嵐島嶺嶽峽崢巒巔鞏幣帥師帳簾幟帶幀幫冪並廣莊慶廬庫廟龐廢異棄張彌彎彈強歸當錄彥徹徑憶憂懷態慫悵愴憐總戀恆懇惡慟愷惻惱悅懸憫驚懼慘懲憊愜慚憚慣憤願懾懶戲戰戶撲執擴掃揚擾撫拋摳搶護報擔擬攏揀擁攔擰撥擇掛摯挾撓擋掙擠揮損撿換搗據擄擲撣攬擱摟攪攜攝擺搖攤撐攆攢敵斂數齋鬥斬斷無舊曠晝顯晉曬曉曄暈暉暫曖術機殺雜權桿條楊傑極構樞棗槍楓梟櫃檸棧棟欄樹棲樣核根格栽桀桂桃桅框案桌桐桑桓桔椏楨檔橋樺槳樁夢檢欞槨橢樓欖櫚檻檳橫櫻櫥櫓歡歐殲歿殤殘殞殯毆毀畢斃氈氣氫匯漢污湯洶溝沒瀝淪滄滬濘注淚瀧瀘瀉潑澤涇潔灑窪淺漿澆濁測濟瀏渾濃潯濤澇淶漣渦渙滌潤澗漲澀澱淵漬漸漁滲溫遊灣濕潰濺滾滯滿瀅濾濫灤濱灘灕瀟瀲濰瀾瀕灝滅燈靈災燦爐燉煒點煉熾爍爛烴燭煙煩燒燁燴燙燼熱煥燜爺牽犧犢狀猶狽獰獨狹獅猙獄獵豬貓獻獺瑪瑋環璽琺瓏琿璉瑣瓊瑤璦瓔瓚甕電畫暢疇療瘧瘍瘡瘋痙癢癆瘓癇癡癟癱癮癩癬癲皚皺盞鹽監蓋盜盤睜睞瞼瞞矚矯磯礬礦碼磚硯礪礫礎碩確礙鹼禮禎禱禍稟祿禪離禿稈種積稱穢稅穩窮竊竅竄窩窺竇豎競篤筍籠築篩箏籌簽簡籙籮簫簍籃籬籟類粵糞糧緊糾紅紂纖約級紀紉緯純紗綱納縱綸紛紙紋紡紐紓線練組紳細織終縐絆紹繹綁絨結繞繪給絢絳絡絕絞統絹繡綏絛繼績緒綾續綺緋綽繩維綿綬繃綢綹綣綜綻綰綠綴緇緙緗緘緬纜緹緲緝緞緱緩締縷編緣縛縝縫縞纏縊縑繽縹縵纓縮繆繅纈繚繕繒韁繾繳罌網羅罰罷羈翹聳恥聶聾職聯聵聰肅腸膚骯腎腫脹脅膽勝朧臚脛脈膾臟臍腦膿腳脫臉臘醃膩騰輿舍艦艙艱艷藝節蕪蘆蒼蘇蘋范莖繭荊薦莢蕎薈薺蕩榮葷熒蕁蔭藥蒞萊蓮蒔獲瑩鶯蘿螢營縈蕭薩蔥蔣藍薊驀薔藺藹蘊蘚虜慮虛蟲雖蝦蝕蟻螞蠶蠱蠣蠻蟄蛻蝸蠟蠅蟬釁銜補襯袞襖襪裝襠褲褸襤觀規覓視覽覬覦覲覷譽謄計訂訃譏討訕訓訊諱謳訝訥許訛訟諷設訪訣證詁訶評詛識詐訴診詆謅詞詔譯詒誆誄試詿詩詰詼誠誅詵話誕詬詮詭詢詣諍該詳詫諢詡誡誣語誚誤誥誘誨誑說誦請諸諏諾讀誹課諉諛誰諗調諂諒諄談誼謀諶諜謊諫諧謔謁謂諤諭諼讒諮諳諺諦謎諞謨讜謖謝謠謗謚謙謐謹謾謫謬譚譖譙讕譜譎讞譴譫讖貝貞負貢財責賢敗賬貨質販貪貧貶購貯貫貳賤賁貼貴貸貿費賀貽賊贄賈賄賃賂贓資賅賑賚賒賦賭贖賞賜賠賴贅賺賽賾贗贊贈贍贏贛趙趕趨躍踐蹺躋踴躊蹤躡蹣躕躥躪軀車軋軌軒軔轉軛輪軟轟軲軻轤軸軼軫軺輕軾載轎較輒輔輛輦輩輝輥輟輜輳輻輯輸轡轅轄輾轆轍辭辯辮邊遼達遷邁運進遠違連遲跡適選遜遞邏遺遙鄧郵鄒鄴鄰鄭鄲醞釃釀釋裡鑑鑾針釘釗釣釵鈣鈦鈍鈔鐘鈉鋇鋼鈑鈐鑰欽鈞鎢鉤鈕鈀鈺錢鉦鉗鈷缽鉞鑽鉬鉭鉀鈿鈾鐵鉑鈴鑠鉛鉚鈰鉉鉈鉍鈮鈹鐸銬銠鉺銪鋮鋏鋣鐃鐺銅鋁銦鎧鍘銖銑鋌鏵銓鎩鉿銚鉻銘錚銫鉸銥鏟銃銨銀銣鑄鐒鋪錸鋱鏈鏗銷鎖鋰鋥鋤鍋鋯鋨鏽銼鋒鋅鐧銳銻鋃鋟鋦錒錆鍺錯錨錛鍀錁錕錫錮鑼錘錐錦鍁錈錇錠鍵鋸錳錙鍥鍇鏘鍶鍔鍬鍛鍰鍍鎂鏤鎮鎘鑷鐫鎳鎦鎬鎊鎰鎵鑌鏢鏜鏝鏍鏞鏡鏑鏃鏇鐔鐐鑥鐓鑭鐠鏹鐙鑊鐳鐲鐮鐿鑔鑣鑲長門閃閆閉問闖閏闈閑閎間閔悶閘鬧閨聞闥閩閭閥閣閡閫鬮閱閬閾閹閶鬩閽閻閼闡闌闃闊闋闔闐闕闞隊陽陰陣階際陸隴陳陘陝隕險隨隱隸雋難雛靂霧霽黴靄靚靜面韃韉韋韌韓韞韜韻頁頂頃頇項順須頊頑顧頓頎頒頌頏預顱領頗頸頡頰頜潁頦頤頻頹頷穎顆題顒顎顓顏額顳顢顛顙顥顫顰顴風颺颮颯颶颼飄飆飛饗飢餳飩餼飪飫飭飯飲餞飾飽飼飴餌饒餉餃餅餑餓餘餒餛餡館饋餿饞饃餾饈饉饅饊饌饢馬馭馱馴馳驅駁驢駛駟駙駒騶駐駝弩駕驛駘驍罵驕驊駱駭駢驪騁驗駿騏騎騍騅驂騙騭騷騖驁騮騫騸驃騾驄驏驟驥驤髏髖髕鬢魘魎魚魷魯魴鱍鮃鮎鱸鮒鮑鱟鲐鮭鮪鮞賊鱭鮫鮮鯗鱘鯁鱺鰱鰹鯉鰣鰷鯀鯊鯇鯽鯖鯪鯫鯡鯤鯧鯝鯢鯰鯛鯨鰺鯔鱝鰈鱷鰍鰉鱂鯿鰲鰭鰨鰥鰩鰳鰾鱈鱉鰻鏞鱖鱔鱗鱒鱧鳥鳩雞鳶鳴鷗鴉鴇鴆鴣鶇鸕鴨鴞鴦鴒鴟鴝鴛鴕鷥鷙鴯鴰鵂鴿鸞鴻鸝鵑鵠鵝鷳鵜鵡鵲鵪鵯鵬鶉鶘鶚鶻鶿鶥鶩鷂鶲鶴鸚鷓鷯鷦鷲鷸鷺鷹鸛麥麩黃黌黷黲黽黿鼉鼴齊齏齒齔齟齡齙齠齜齦齬齪齲齷龍龔龕龜";

fn trad_to_simp_map() -> &'static HashMap<char, char> {
    static MAP: OnceLock<HashMap<char, char>> = OnceLock::new();
    MAP.get_or_init(|| {
        let mut m = HashMap::new();
        for (t, s) in TRAD_CHARS.chars().zip(SIMP_CHARS.chars()) {
            if t != s {
                m.entry(t).or_insert(s);
            }
        }
        m
    })
}

pub fn to_simplified_chinese(input: &str) -> String {
    if input.is_empty() {
        return String::new();
    }
    let map = trad_to_simp_map();
    input
        .chars()
        .map(|c| *map.get(&c).unwrap_or(&c))
        .collect()
}

fn noise_quality_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?i)臻彩视界|臻彩|杜比视界|杜比全景声|杜比|蓝光原盘|蓝光|原盘|未删减版|导演剪辑版|加长版|完整版|remux|bluray|blu-ray|2160p|1080p|720p|4k|uhd|hdr10\+?|hdr|dovi|dolby|hevc|h\.?265|x265|国粤双语|国粤|中英双语|双语|中字|60帧|60fps|高码率|高码").unwrap()
    })
}

fn punct_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r#"[\s《》【】\[\]（）()<>「」『』·.\-_:：|/,，。！!？?'"“”‘’~]+"#).unwrap()
    })
}

fn trailer_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?i)预告片|先导预告|终极预告|预告|花絮|片花|特辑|电影解说|剧集解说|解说版|解说|枪版|抢先版|\bTC\b|\bTS\b").unwrap()
    })
}

pub fn normalize_for_search_match(raw: &str, strip_quality: bool) -> String {
    let mut s = to_simplified_chinese(raw.trim()).to_lowercase();
    if strip_quality {
        s = noise_quality_re().replace_all(&s, "").into_owned();
    }
    punct_re().replace_all(&s, "").into_owned()
}

#[derive(Debug, Clone, Default)]
pub struct SearchMeta<'a> {
    pub vod_name: &'a str,
    pub vod_sub: Option<&'a str>,
    pub vod_actor: Option<&'a str>,
    pub vod_director: Option<&'a str>,
    pub vod_remarks: Option<&'a str>,
}

fn apply_trailer_penalty(score: i32, raw_title: &str, raw_keyword: &str) -> i32 {
    if score <= 0 {
        return 0;
    }
    if trailer_re().is_match(raw_keyword) {
        return score;
    }
    if trailer_re().is_match(raw_title) {
        return (score - 18).max(10);
    }
    score
}

pub fn score_vod_relevance(meta: &SearchMeta<'_>, raw_keyword: &str) -> i32 {
    let trimmed_kw = raw_keyword.trim();
    if trimmed_kw.is_empty() {
        return 0;
    }
    let norm_query = normalize_for_search_match(trimmed_kw, false);
    if norm_query.is_empty() {
        return 0;
    }
    let raw_title = meta.vod_name.trim();
    if raw_title.is_empty() {
        return 0;
    }
    let norm_title_full = normalize_for_search_match(raw_title, false);
    let clean = normalize_for_search_match(raw_title, true);
    let norm_title_clean = if clean.is_empty() {
        norm_title_full.clone()
    } else {
        clean
    };

    if norm_title_clean == norm_query || norm_title_full == norm_query {
        return apply_trailer_penalty(100, raw_title, trimmed_kw);
    }
    if norm_title_clean.starts_with(&norm_query) || norm_title_full.starts_with(&norm_query) {
        let extra = norm_title_clean
            .chars()
            .count()
            .saturating_sub(norm_query.chars().count()) as i32;
        return apply_trailer_penalty((95 - extra.min(12)).max(82), raw_title, trimmed_kw);
    }
    if norm_title_clean.contains(&norm_query) || norm_title_full.contains(&norm_query) {
        return apply_trailer_penalty(78, raw_title, trimmed_kw);
    }

    let raw_tokens: Vec<String> = to_simplified_chinese(trimmed_kw)
        .to_lowercase()
        .split(|c: char| c.is_whitespace() || matches!(c, '·' | '.' | '-' | '_' | ':' | '：' | '|' | '/'))
        .map(|t| normalize_for_search_match(t, false))
        .filter(|t| !t.is_empty())
        .collect();
    if raw_tokens.len() >= 2 {
        let combined = format!(
            "{}{}",
            norm_title_full,
            normalize_for_search_match(meta.vod_remarks.unwrap_or(""), false)
        );
        if raw_tokens.iter().all(|tok| combined.contains(tok)) {
            return apply_trailer_penalty(72, raw_title, trimmed_kw);
        }
    }

    if let Some(sub) = meta.vod_sub {
        let norm_sub = normalize_for_search_match(sub, false);
        if !norm_sub.is_empty() && norm_sub.contains(&norm_query) {
            return apply_trailer_penalty(68, raw_title, trimmed_kw);
        }
    }

    if norm_query.chars().count() >= 2 {
        let combined_cast = format!(
            "{} {}",
            meta.vod_actor.unwrap_or(""),
            meta.vod_director.unwrap_or("")
        );
        let norm_cast = normalize_for_search_match(&combined_cast, false);
        if !norm_cast.is_empty() && norm_cast.contains(&norm_query) {
            return apply_trailer_penalty(58, raw_title, trimmed_kw);
        }
    }

    0
}

pub fn filter_and_rank_vod_items(
    items: Vec<(VodItem, Option<String>, Option<String>, Option<String>)>,
    keyword: &str,
) -> Vec<VodItem> {
    let mut scored: Vec<(VodItem, i32, usize)> = Vec::new();
    for (idx, (item, vod_sub, vod_actor, vod_director)) in items.into_iter().enumerate() {
        let score = score_vod_relevance(
            &SearchMeta {
                vod_name: &item.vod_name,
                vod_sub: vod_sub.as_deref(),
                vod_actor: vod_actor.as_deref(),
                vod_director: vod_director.as_deref(),
                vod_remarks: item.vod_remarks.as_deref(),
            },
            keyword,
        );
        if score > 0 {
            scored.push((item, score, idx));
        }
    }
    scored.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.2.cmp(&b.2)));
    scored.into_iter().map(|(item, _, _)| item).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_traditional_and_quality_noise_matching() {
        assert_eq!(to_simplified_chinese("慶餘年第二季"), "庆余年第二季");
        let exact = score_vod_relevance(
            &SearchMeta {
                vod_name: "4K 杜比视界 庆余年",
                ..Default::default()
            },
            "慶餘年",
        );
        assert_eq!(exact, 100);
        let unrelated = score_vod_relevance(
            &SearchMeta {
                vod_name: "新闻联播",
                ..Default::default()
            },
            "庆余年",
        );
        assert_eq!(unrelated, 0);
    }
}
