/**
 * Sevkiyat fişi modülü (eski: muhasebe teslim fişi).
 * Fişler kumas_stok çıkış hareketlerinden otomatik üretilir.
 * İrsaliye numarası / muhasebeye gönderme akışı yok — yalnızca sevkiyat kaydı ve yazdırma.
 */

/* ─── Durum değişkenleri ─── */
let _muhasebeFisCache    = [];
let _muhasebeFisFiltre   = { q: '', tip: 'HEPSİ', bas: '', bit: '' };
let _muhasebeFisAcik     = {};
let _muhasebeFisGecmisAcik = false;
let _muhasebeFisCekiAktif  = null;
let _muhasebeFisCacheAt  = 0;
let _muhasebeFisListeLimit = 10;
let _muhasebeFisStokKaynak = null;
const MUHASEBE_FIS_SAYFA_ADIM_TELEFON = 10;
/* Masaüstünde 50'şer (04.11.2026 görsel yenileme, kullanıcı onayı); telefonda 10 */
function muhasebeFisSayfaAdim() { return (typeof window !== 'undefined' && window.ERP_MOBIL_LITE) ? MUHASEBE_FIS_SAYFA_ADIM_TELEFON : 50; }
const MUHASEBE_FIS_STOK_GUN = 120;
const MUHASEBE_FIS_STOK_LIMIT = 600;
const MUHASEBE_FIS_CACHE_MS = 120000;

/* ─── Yardımcılar ─── */

function muhasebeFisEsc(v) {
    if (typeof pdfEsc === 'function') return pdfEsc(v);
    return String(v ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}

function muhasebeFisNormalize(row) {
    if (!row) return null;
    const id = String(row.id || '').trim();
    if (!id) return null;
    // irsaliye_no kolonundan veya notlar içindeki [IRS:...] tag'inden oku
    let irsNo = String(row.irsaliye_no || '').trim();
    if (!irsNo) {
        const m = String(row.notlar || '').match(/\[IRS:([^\]]+)\]/i);
        if (m) irsNo = m[1].trim();
    }
    const durum = irsNo ? 'IRSALIYE_KESILDI' : 'BEKLEMEDE';
    return {
        id,
        fis_no:       String(row.fis_no || '').trim(),
        created_at:   row.created_at || new Date().toISOString(),
        depo_grup:    String(row.depo_grup || 'MAMUL').toUpperCase(),
        musteri:      String(row.musteri || '').toUpperCase().trim(),
        teslim_alan:  String(row.teslim_alan || '').trim(),
        teslim_tel:   String(row.teslim_tel || '').trim(),
        plaka:        String(row.plaka || '').toUpperCase().trim(),
        sofor:        String(row.sofor || '').trim(),
        teslim_adres: String(row.teslim_adres || '').trim(),
        irsaliye_no:  irsNo,
        notlar:       String(row.notlar || '').trim(),
        kalemler:     Array.isArray(row.kalemler) ? row.kalemler : [],
        hareket_ids:  Array.isArray(row.hareket_ids) ? row.hareket_ids.map(String) : [],
        durum,
        created_by:   String(row.created_by || '').trim()
    };
}

function muhasebeFisBul(id) {
    return (_muhasebeFisCache || []).find(f => String(f.id) === String(id)) || null;
}

/* ─── Kalıcı fiş numarası (M5a, 18.10.2026): SF-<yıl>-<sıra> veritabanında (sevk_fis). Numara HAREKETTEN okunur
   (sevk_fis_hareket: hareket → fiş) — bugünkü MF- numarası çok satırlı fişte hareketlerin yüklenme sırasına göre
   değişebiliyor. Numarası olmayan fiş (okunamazsa) bugünkü MF- numarasıyla görünür. İplik fişleri (M8b-2, 28.10.2026): bağ
   sevk_fis_iplik'te (iplik hareketinin kimliği sayı; önbellekte 'i:<id>'), numara sırası kumaş / mamülle ortak.
   Program yalnız okur; eski MF- numarası listede küçük yazıyla ve aramada kalır. ─── */
const _muhasebeFisSfNo = new Map();       // hareket id → SF numarası
const _muhasebeFisSfSorulma = new Map();  // hareket id → son soruluş (numarasız cevap 2 dk'da bir yeniden sorulur)
const _muhasebeFisSfBekleyen = new Map(); // hareket id → süren istek (aynı anda iki çizim aynı numarayı iki kez sormasın)
let _muhasebeFisSfKapali = false;         // tablo kurulu değil → hiç sorulmaz
let _muhasebeFisSfIplikKapali = false;    // sevk_fis_iplik kurulu değil (SQL 21) → iplik fişi sorulmaz
let _muhasebeFisSfSurum = 0;              // yeni numara geldikçe artar (liste imzasına girer)
const MUHASEBE_FIS_SF_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Önbellek anahtarı: kumaş / mamül hareketi uuid, iplik hareketi 'i:<sayı>'. */
function muhasebeFisSfAnahtar(fis, id) {
    return String(fis && fis.depo_grup || '').toUpperCase() === 'IPLIK' ? 'i:' + String(id) : String(id);
}

function muhasebeFisSfNo(fis) {
    if (!fis) return '';
    for (const id of (fis.hareket_ids || [])) {
        const sf = _muhasebeFisSfNo.get(muhasebeFisSfAnahtar(fis, id));
        if (sf) return sf;
    }
    return '';
}

/** Ekranda / belgede gösterilecek numara: kalıcı numara varsa o, yoksa bugünkü MF-. */
function muhasebeFisGorunenNo(fis) {
    return muhasebeFisSfNo(fis) || String((fis && fis.fis_no) || '');
}

/** Fişlerin kalıcı numarasını oku (her fişin ilk hareketi; 100'lük parçalar; bilinenler yeniden sorulmaz).
 *  En çok opts.bekle ms (varsayılan 2,5 sn) bekler — geç gelen cevap bir sonraki çizimde görünür. */
async function muhasebeFisKaliciNoYukle(fisler, opts) {
    opts = opts || {};
    if ((_muhasebeFisSfKapali && _muhasebeFisSfIplikKapali) || typeof sb === 'undefined' || !sb) return;
    const simdi = Date.now();
    const ids = [], iplikIds = [];
    const surenler = new Set();
    for (const f of (fisler || [])) {
        if (!f || muhasebeFisSfNo(f)) continue;
        const iplik = String(f.depo_grup || '').toUpperCase() === 'IPLIK';
        if (iplik ? _muhasebeFisSfIplikKapali : _muhasebeFisSfKapali) continue;
        const id = String((f.hareket_ids || [])[0] || '');
        if (!(iplik ? /^\d+$/.test(id) : MUHASEBE_FIS_SF_UUID.test(id))) continue;
        const a = muhasebeFisSfAnahtar(f, id);
        if (ids.includes(a) || iplikIds.includes(a)) continue;
        if (_muhasebeFisSfBekleyen.has(a)) { surenler.add(_muhasebeFisSfBekleyen.get(a)); continue; }
        if (simdi - (_muhasebeFisSfSorulma.get(a) || 0) < MUHASEBE_FIS_CACHE_MS) continue;
        (iplik ? iplikIds : ids).push(a);
    }
    if (!ids.length && !iplikIds.length && !surenler.size) return;
    const parcalar = [];
    for (let i = 0; i < ids.length; i += 100) parcalar.push({ tablo: 'sevk_fis_hareket', p: ids.slice(i, i + 100) });
    for (let i = 0; i < iplikIds.length; i += 100) parcalar.push({ tablo: 'sevk_fis_iplik', p: iplikIds.slice(i, i + 100) });
    const yeni = parcalar.map(({ tablo, p }) => {
        const iplik = tablo === 'sevk_fis_iplik';
        const istek = (async () => {
            const { data, error } = await sb.from(tablo).select('eski_id,sevk_fis(fis_no)').in('eski_id', iplik ? p.map((a) => a.slice(2)) : p);
            if (error) {
                if (/PGRST20[05]|42P01|does not exist|could not find/i.test(`${error.code || ''} ${error.message || ''}`)) {
                    if (iplik) _muhasebeFisSfIplikKapali = true; else _muhasebeFisSfKapali = true;
                }
                return;
            }
            p.forEach((id) => _muhasebeFisSfSorulma.set(id, simdi));
            let yeniNo = 0;
            (data || []).forEach((r) => {
                const sf = r && r.sevk_fis && r.sevk_fis.fis_no;
                const a = (iplik ? 'i:' : '') + String(r && r.eski_id);
                if (sf && _muhasebeFisSfNo.get(a) !== String(sf)) { _muhasebeFisSfNo.set(a, String(sf)); yeniNo++; }
            });
            if (yeniNo) {
                _muhasebeFisSfSurum++;
                /* bekleme süresini aşan cevap: fiş ekranı açıksa liste kendiliğinden tazelenir (imza değişmediyse çizilmez) */
                setTimeout(() => {
                    const liste = document.getElementById('main-list');
                    if (liste && typeof appMode === 'string' && appMode === 'MUHASEBE_FIS' && Array.isArray(_muhasebeFisCache) && _muhasebeFisCache.length) {
                        muhasebeFisListeGovdeYaz(liste, _muhasebeFisCache);
                    }
                }, 0);
            }
        })().catch((e) => console.warn('muhasebeFisKaliciNoYukle', e))
            .finally(() => p.forEach((id) => { if (_muhasebeFisSfBekleyen.get(id) === istek) _muhasebeFisSfBekleyen.delete(id); }));
        p.forEach((id) => _muhasebeFisSfBekleyen.set(id, istek));
        return istek;
    });
    const is = Promise.all([...yeni, ...surenler]);
    await Promise.race([is, new Promise((r) => setTimeout(r, opts.bekle != null ? opts.bekle : 2500))]);
}

/** Tek fişin gösterilecek numarası (çıkış sonrası bildirim, belge): kalıcı numarayı sorar, yoksa MF-. */
async function muhasebeFisNoAl(fis) {
    if (!fis) return '';
    try { await muhasebeFisKaliciNoYukle([fis], { bekle: 2000 }); } catch (e) {}
    return muhasebeFisGorunenNo(fis);
}

/* ─── Supabase: fiş ekranı için sınırlı stok çekme ─── */

async function muhasebeFisStokTablosuCek(tablo, opts) {
    opts = opts || {};
    if (typeof sb === 'undefined' || !sb) return [];
    const cols = (typeof erpSyncLightCols === 'function')
        ? erpSyncLightCols(tablo)
        : ((typeof ERP_SYNC_LIGHT_COLS !== 'undefined' && ERP_SYNC_LIGHT_COLS[tablo]) || '*');
    const limit = Math.min(Math.max(parseInt(opts.limit, 10) || MUHASEBE_FIS_STOK_LIMIT, 50), 2000);
    try {
        let q = sb.from(tablo).select(cols).order('created_at', { ascending: false }).limit(limit);
        if (opts.sinceIso) q = q.gte('created_at', opts.sinceIso);
        if (opts.beforeIso) q = q.lt('created_at', opts.beforeIso);
        const { data, error } = await q;
        if (error) {
            console.warn('[MF]', tablo, 'sınırlı yükleme:', error.message);
            return [];
        }
        return Array.isArray(data) ? data : [];
    } catch (e) {
        console.warn('[MF]', tablo, 'sınırlı yükleme exception:', e.message);
        return [];
    }
}

function muhasebeFisStokKaynakBirlestir(tablo, batch) {
    if (!batch?.length || typeof dataCache === 'undefined') return;
    if (typeof erpSyncUnionById === 'function') {
        dataCache[tablo] = erpSyncUnionById(batch, dataCache[tablo] || []);
    } else {
        const map = new Map((dataCache[tablo] || []).map(r => [String(r.id), r]));
        batch.forEach(r => map.set(String(r.id), { ...(map.get(String(r.id)) || {}), ...r }));
        dataCache[tablo] = Array.from(map.values());
    }
}

function muhasebeFisStokEnEskiIso(rows) {
    let min = Infinity;
    (rows || []).forEach(r => {
        const t = Date.parse(r?.created_at || '');
        if (Number.isFinite(t) && t < min) min = t;
    });
    return Number.isFinite(min) ? new Date(min).toISOString() : null;
}

async function muhasebeFisStokKaynakYukle(opts) {
    opts = opts || {};
    const eski = !!opts.eski;
    if (!eski && _muhasebeFisStokKaynak?.ilkYuklendi && !opts.force) return;

    let sinceIso = opts.sinceIso || null;
    let beforeIso = null;
    if (eski && _muhasebeFisStokKaynak?.enEskiIso) {
        beforeIso = _muhasebeFisStokKaynak.enEskiIso;
        sinceIso = new Date(Date.parse(beforeIso) - MUHASEBE_FIS_STOK_GUN * 86400000).toISOString();
    } else if (!sinceIso) {
        sinceIso = new Date(Date.now() - MUHASEBE_FIS_STOK_GUN * 86400000).toISOString();
    }

    const fetchOpts = { sinceIso, beforeIso, limit: MUHASEBE_FIS_STOK_LIMIT };
    const [kumasBatch, iplikBatch] = await Promise.all([
        muhasebeFisStokTablosuCek('kumas_stok', fetchOpts),
        muhasebeFisStokTablosuCek('iplik_stok', fetchOpts)
    ]);
    muhasebeFisStokKaynakBirlestir('kumas_stok', kumasBatch);
    muhasebeFisStokKaynakBirlestir('iplik_stok', iplikBatch);

    const batchEnEski = muhasebeFisStokEnEskiIso([...kumasBatch, ...iplikBatch]);
    const prevEnEski = _muhasebeFisStokKaynak?.enEskiIso || null;
    let enEskiIso = batchEnEski || sinceIso;
    if (prevEnEski && batchEnEski) {
        enEskiIso = Date.parse(batchEnEski) < Date.parse(prevEnEski) ? batchEnEski : prevEnEski;
    } else if (prevEnEski) {
        enEskiIso = prevEnEski;
    }

    const bosBatch = !kumasBatch.length && !iplikBatch.length;
    let tamMi = !!(_muhasebeFisStokKaynak?.tamMi);
    if (eski && bosBatch) tamMi = true;
    else if (!eski && bosBatch) tamMi = true;

    _muhasebeFisStokKaynak = {
        ilkYuklendi: true,
        enEskiIso,
        tamMi
    };
}

/* ─── Supabase: kumas_stok taze çekme (tek fiş / detay) ─── */



/* ─── Ana yükleme ─── */

async function muhasebeFisleriYukle(opts) {
    opts = opts || {};
    if (opts.fromCache !== true) {
        await muhasebeFisStokKaynakYukle({ force: !!opts.force, eski: !!opts.eski });
    }
    _muhasebeFisCache = muhasebeFisHareketlerdenOlustur();
    _muhasebeFisCacheAt = Date.now();
    await muhasebeFisKaliciNoYukle(_muhasebeFisCache);
    return _muhasebeFisCache;
}

/* ─── İrsaliye işaretleme (iptal — UI'dan kaldırıldı) ─── */
async function muhasebeFisIrsaliyeIsaretle() {
    if (typeof erpToast === 'function') erpToast('İrsaliye numarası girişi kaldırıldı. Bu ekran yalnızca sevkiyat fişleridir.', 'info');
}
async function muhasebeFisBeklemeyeAl() {
    if (typeof erpToast === 'function') erpToast('İrsaliye durumu kullanılmıyor.', 'info');
}

/* ─── Hareketlerden fiş üretme ─── */

function muhasebeFisCikisTipiMi(h) {
    const tip = String(h?.islem_turu || '').toUpperCase()
        .replace(/İ/g,'I').replace(/Ç/g,'C').replace(/Ş/g,'S');
    if (tip.includes('CIKIS')) return true;
    if (tip.includes('GIRIS')) return false;
    return null;
}

/** Stok giriş / stok sayım muhasebe fişine girmez — yalnızca gerçek sevkiyat çıkışları. */
function muhasebeFisMuhasebeDisiHareketMi(h) {
    if (!h) return true;
    const notlar = String(h.notlar || '').toUpperCase()
        .replace(/İ/g, 'I').replace(/Ş/g, 'S');
    if (notlar.includes('[SAYIM]') || notlar.includes('STOK_SAYIM') || /\bSAYIM\b/.test(notlar)) return true;
    const kb = String(h.kaynak_birim || '').toUpperCase()
        .replace(/İ/g, 'I').replace(/Ş/g, 'S');
    if (kb.includes('SAYIM') || kb.includes('STOK_SAYIM')) return true;
    // Açık stok girişi
    if (muhasebeFisCikisTipiMi(h) === false) return true;
    return false;
}

function muhasebeFisMamulCikisHareketiMi(h) {
    if (!h) return false;
    if (muhasebeFisMuhasebeDisiHareketMi(h)) return false;
    if (typeof kumasStokHareketiMamulDepoMu === 'function' && !kumasStokHareketiMamulDepoMu(h)) return false;
    // Muhasebe fişi: müşteri/firma olan gerçek sevkiyat çıkışı
    if (!String(h.firma || '').trim()) return false;
    const tip = muhasebeFisCikisTipiMi(h);
    if (tip === true) return true;
    return false;
}

function muhasebeFisSevkYerOku(h) {
    let yer = '';
    if (typeof depoNotEtiketOku === 'function') yer = String(depoNotEtiketOku(h?.notlar, 'SEVK_YER') || '').trim();
    else {
        const m = String(h?.notlar || '').match(/\[SEVK_YER:([^\]]+)\]/i);
        yer = m ? m[1].trim() : '';
    }
    return yer.toUpperCase().replace(/İ/g, 'I').replace(/Ş/g, 'S').replace(/Ğ/g, 'G').replace(/Ü/g, 'U').replace(/Ö/g, 'O').replace(/Ç/g, 'C');
}

/** Boyahane teslimi / iadesi satırı mı (E2, [BOYA_GRUP:…] — ORTAK kural 30 ortakBoyaSatiriMi). SQL 30 erp_fis_grup 2. sürümü ile AYNI ölçüt:
    Boyahane teslimi (ÇIKIŞ, firma = boyahane) fişe girer, iç birim transferi sayılmaz; iade (GİRİŞ) zaten fişe girmez. */
function muhasebeFisBoyaSatiriMi(h) {
    return typeof ortakBoyaSatiriMi === 'function' && ortakBoyaSatiriMi(h?.notlar);
}

/** İç birim transferleri muhasebe fişine girmez. */
function muhasebeFisIcBirimSevkMi(h) {
    const yer = muhasebeFisSevkYerOku(h);
    const notlar = String(h?.notlar || '').toUpperCase();
    // Dokuma Depo iç sevkiyat (konfeksiyon / terbiye / genel depo); [BOYA_GRUP] taşıyan Boyahane teslimi iç birim DEĞİL (SQL 30)
    if (notlar.includes('DOKUMA_DEPO_SEVK')) {
        return yer === 'KONFEKSIYON' || (yer === 'BOYAHANE' && !muhasebeFisBoyaSatiriMi(h)) || yer === 'GENEL_DEPO';
    }
    if (yer === 'SIMTEKS DOKUMA' || yer === 'SIMTEKS KONFEKSIYON') return true;
    const firma = String(h?.firma || '').trim().toUpperCase()
        .replace(/İ/g, 'I').replace(/Ş/g, 'S');
    if (firma === 'SIMTEKS DOKUMA' || firma === 'SIMTEKS KONFEKSIYON') return true;
    return false;
}

function muhasebeFisKumasCikisHareketiMi(h) {
    if (!h) return false;
    if (muhasebeFisMuhasebeDisiHareketMi(h)) return false;
    if (typeof kumasStokHareketiMamulDepoMu === 'function' && kumasStokHareketiMamulDepoMu(h)) return false;
    const kb = String(h.kaynak_birim || '').toUpperCase();
    const kumasKb = kb === 'DEPO_HAREKET_KUMAS' || kb.startsWith('DEPO_HAREKET_KUMAS')
        || kb === 'DEPO_HAREKET_HAM_KUMAS' || kb === 'DEPO_HAREKET_MAMUL_KUMAS'
        || kb === 'HAM_KUMAS' || kb === 'MAMUL_KUMAS' || kb === 'KUMAS';
    if (!kumasKb) return false;
    const notlar = String(h.notlar || '').toUpperCase();
    // Dokuma hazırlık / iç stok hareketleri hariç; müşteri sevkiyatı dahil
    if (notlar.includes('DOKUMA_SEVKE_HAZIR')) return false;
    if (notlar.includes('DOKUMA_DEPO_SEVK') || notlar.includes('[DOKUMA_DEPO')) {
        /* müşteriye sevk fiş alır; Boyahane teslimi ([BOYA_GRUP] + yer BOYAHANE, SQL 30 erp_fis_grup 2. sürüm) de alır; öbür iç sevkler almaz */
        const yer = muhasebeFisSevkYerOku(h);
        if (yer !== 'MUSTERI' && !(yer === 'BOYAHANE' && muhasebeFisBoyaSatiriMi(h))) return false;
    } else if (notlar.includes('DOKUMA_DEPO')) {
        return false;
    }
    if (!String(h.firma || '').trim()) return false;
    if (muhasebeFisIcBirimSevkMi(h)) return false;
    const tip = muhasebeFisCikisTipiMi(h);
    if (tip === true) return true;
    return false;
}

/** İplik hareketinin fiş firması (M8b-2, 28.10.2026): iplik_stok'ta firma sütunu YOK — depo formu firmayı aracı firmaya, fason / boya
    gönderimi gideceği firmaya ve [FASON_FIRMA:] etiketine yazar. Firma bulunamadığı için iplik fişleri hiç oluşmuyordu (SQL 21
    erp_iplik_fis_firma aynı kural). */
function muhasebeFisIplikFirma(h) {
    const t = (v) => String(v == null ? '' : v).trim();
    return t(h && h.firma) || t(h && h.araci_firma) || t(h && h.gidecegi_firma) || muhasebeFisNotMetaOku(h && h.notlar, 'FASON_FIRMA');
}
/** Fiş kuralları firma alanını okur: iplik satırına fiş firması eklenmiş kopya (satırın kendisi değişmez). */
function muhasebeFisIplikSatiri(h) {
    if (!h || String(h.firma || '').trim()) return h;
    const f = muhasebeFisIplikFirma(h);
    return f ? { ...h, firma: f } : h;
}

function muhasebeFisIplikCikisHareketiMi(h) {
    if (!h) return false;
    if (muhasebeFisMuhasebeDisiHareketMi(h)) return false;
    if (typeof iplikDepoHareketiMi === 'function' && !iplikDepoHareketiMi(h)) return false;
    if (!String(h.firma || '').trim()) return false;
    if (muhasebeFisIcBirimSevkMi(h)) return false;
    const tip = muhasebeFisCikisTipiMi(h);
    if (tip === true) return true;
    if (tip === false) return false;
    const kg = parseFloat(h.miktar_kg) || 0;
    const mt = parseFloat(h.miktar_mt) || 0;
    const ad = parseInt(h.cuval_sayisi, 10) || 0;
    return kg < -1e-9 || mt < -1e-9 || ad < 0;
}

function muhasebeFisDepoGrupEtiket(depoGrup) {
    const g = String(depoGrup || '').toUpperCase();
    if (g === 'KUMAS') return 'Kumaş';
    if (g === 'IPLIK') return 'İplik';
    return 'Mamül';
}

function muhasebeFisNotMetaOku(s, key) {
    const m = String(s || '').match(new RegExp('\\[' + key + ':([^\\]]+)\\]', 'i'));
    return m ? m[1].trim() : '';
}

/** Fiş notundan satır bazlı "Çeki: N top · …" özetlerini temizle (ilk satır yanılgısı olmasın). */
function muhasebeFisNotlarCekiMetniTemizle(txt) {
    return String(txt || '')
        .replace(/\s*Çeki\s*:\s*\d+\s*top(?:\s*[·•\-]\s*[\d.,]+\s*(?:mt|kg))*/gi, '')
        .replace(/\s*Çeki\s*:\s*[^\n\[]+/gi, '')
        .replace(/\s*·\s*·+/g, ' · ')
        .replace(/^\s*·\s*|\s*·\s*$/g, '')
        .replace(/\s{2,}/g, ' ')
        .trim();
}

function muhasebeFisHareketGrupAnahtari(h) {
    /* Aynı sevkiyatın satırları [FIS:<kimlik>] taşıyorsa tek fiştir (Dokuma Depo toplu müşteri sevki kalemleri
       sırayla yazar; 2 dakikalık dilim sınırına denk gelince fiş ikiye bölünmesin — 14.10.2026). */
    const fisGrup = muhasebeFisNotMetaOku(h.notlar, 'FIS');
    if (fisGrup) return ['FIS', fisGrup, String(h.firma||'').trim().toUpperCase()].join('|');
    const ts = h.created_at ? new Date(h.created_at).getTime() : 0;
    const bucket = Number.isFinite(ts) ? Math.floor(ts / 120000) : 0;
    const teslim = typeof depoNotlarTeslimOku === 'function' ? depoNotlarTeslimOku(h.notlar) : '';
    return [bucket, String(h.firma||'').trim().toUpperCase(), String(teslim||'').trim().toUpperCase(),
            String(h.updated_by||'').trim().toUpperCase()].join('|');
}

function muhasebeFisKalemDoluMu(k) {
    if (!k) return false;
    return (parseInt(k.adet,10)||0) > 0 || Math.abs(parseFloat(k.mt)||0) > 1e-9 || Math.abs(parseFloat(k.kg)||0) > 1e-9;
}

/** Miktar 0 olsa bile ürün satırı varsa fiş/PDF'de göster. */
function muhasebeFisKalemGosterilebilirMi(k) {
    if (!k) return false;
    if (muhasebeFisKalemDoluMu(k)) return true;
    return !!(String(k.stok_kodu || '').trim() || String(k.urun_adi || '').trim() || String(k.kumas_cinsi || '').trim());
}

function muhasebeFisSayiAbs(v) {
    if (v == null || v === '') return 0;
    if (typeof v === 'number') return Math.abs(v) || 0;
    const s = String(v).trim().replace(/\s/g, '').replace(',', '.');
    const n = parseFloat(s);
    return Number.isFinite(n) ? Math.abs(n) : 0;
}

/** Fişe bağlı stok hareketlerini cache'den (gerekirse id ile) çöz. */
function muhasebeFisHareketleriCoz(fis) {
    const hIds = (fis?.hareket_ids || []).filter(id => id != null && id !== '').map(String);
    if (!hIds.length) return [];
    const idSet = new Set(hIds);
    const grup = String(fis?.depo_grup || '').toUpperCase();
    if (grup === 'IPLIK') {
        const iplik = typeof dataCache !== 'undefined' ? (dataCache.iplik_stok || []) : [];
        return iplik.filter(h => idSet.has(String(h.id)));
    }
    const kumas = typeof dataCache !== 'undefined' ? (dataCache.kumas_stok || []) : [];
    return kumas.filter(h => idSet.has(String(h.id)));
}

/**
 * Fiş kalemlerini her zaman güncel hareketlerden üret.
 * Cache'deki fis.kalemler boş/eski olsa bile PDF ve çeki dolu kalsın.
 */
function muhasebeFisKalemleriCoz(fis) {
    if (!fis) return [];
    const grup = String(fis.depo_grup || 'MAMUL').toUpperCase();
    const hareketler = muhasebeFisHareketleriCoz(fis);
    let kalemler = [];
    if (hareketler.length) {
        kalemler = hareketler
            .map(h => muhasebeFisKalemBagla(muhasebeFisKalemFromPayload(h, grup), h))
            .filter(muhasebeFisKalemGosterilebilirMi);
    }
    if (!kalemler.length) {
        kalemler = (fis.kalemler || []).filter(muhasebeFisKalemGosterilebilirMi);
    }
    return kalemler;
}

/* ─── Satış fiyatı (src/stok/js/34-satis-fiyat.js, 14.10.2026) ───
   YALNIZ fiyat yetkili oturumda fiş tablosunda "Birim fiyat" + "Tutar" sütunları çıkar (yetkiyi ve fiyatı sunucu verir;
   yetkisizde sütun da yok). Fiyat kaleme / fişe / harekete YAZILMAZ: çizilirken siparişin kalemindeki fiyattan okunur;
   kalem yalnız hangi sipariş kalemine ait olduğunu taşır (sip_id, sip_ki). */
function muhasebeFisKalemBagla(k, h) {
    if (!k || typeof satisFiyatHareketBagi !== 'function') return k;
    const b = satisFiyatHareketBagi(h);
    if (b) { k.sip_id = b.sid; k.sip_ki = b.ki; }
    return k;
}
function muhasebeFisFiyatAcikMi() {
    return typeof satisFiyatYetkiliMi === 'function' && satisFiyatYetkiliMi();
}
/* Yazdır / PDF'te fiyat: yetkili kişi seçer, varsayılan KAPALI (kâğıt fiş şoföre / müşteriye gidebilir) */
let _muhasebeFisCiktiFiyatli = false;
function muhasebeFisCiktiFiyatSec(v) {
    _muhasebeFisCiktiFiyatli = !!v;
    document.querySelectorAll('input.mf-fiyat-cikti').forEach(el => { el.checked = _muhasebeFisCiktiFiyatli; });
}
function muhasebeFisCiktiFiyatHtml() {
    if (!muhasebeFisFiyatAcikMi()) return '';
    return `<label class="mf-btn" title="Yazdır / PDF'te birim fiyat ve tutar da çıksın (yalnız fiyat yetkisi olanlar görür)" style="cursor:pointer;gap:6px" onclick="event.stopPropagation()"><input type="checkbox" class="mf-fiyat-cikti" ${_muhasebeFisCiktiFiyatli ? 'checked' : ''} onchange="muhasebeFisCiktiFiyatSec(this.checked)"><span>🔒 Çıktıda fiyat</span></label>`;
}

/** [CEKI:] yoksa mt/kg/top'tan tek satırlık çeki üret. */
function muhasebeFisCekiSatirlariUret(hareket) {
    if (!hareket) return null;
    if (typeof kumasCekiNotlarOku === 'function') {
        const mevcut = kumasCekiNotlarOku(hareket.notlar);
        if (mevcut && mevcut.length) return mevcut;
    }
    const mt = muhasebeFisSayiAbs(hareket.miktar_mt);
    const kg = muhasebeFisSayiAbs(hareket.miktar_kg);
    const tops = Math.round(muhasebeFisSayiAbs(hareket.cuval_sayisi) || muhasebeFisSayiAbs(hareket.top_sayisi) || 0);
    if (mt <= 1e-9 && kg <= 1e-9 && tops <= 0) return null;
    if (tops > 1 && mt > 1e-9) {
        const birimMt = mt / tops;
        const birimKg = kg > 1e-9 ? kg / tops : 0;
        const out = [];
        for (let i = 0; i < tops; i++) {
            out.push({ no: i + 1, mt: Math.round(birimMt * 100) / 100, kg: Math.round(birimKg * 100) / 100 });
        }
        const sumMt = out.reduce((s, r) => s + r.mt, 0);
        const sumKg = out.reduce((s, r) => s + r.kg, 0);
        if (out.length) {
            out[out.length - 1].mt = Math.round((out[out.length - 1].mt + (mt - sumMt)) * 100) / 100;
            if (kg > 1e-9) out[out.length - 1].kg = Math.round((out[out.length - 1].kg + (kg - sumKg)) * 100) / 100;
        }
        return out;
    }
    return [{ no: 1, mt: mt || 0, kg: kg || (tops > 0 ? tops : 0) }];
}

async function muhasebeFisHareketleriTazele(fis) {
    const hIds = (fis?.hareket_ids || []).filter(id => id != null && id !== '').map(String);
    if (!hIds.length || typeof sb === 'undefined' || !sb) return muhasebeFisHareketleriCoz(fis);
    const grup = String(fis?.depo_grup || '').toUpperCase();
    const tablo = grup === 'IPLIK' ? 'iplik_stok' : 'kumas_stok';
    try {
        const cols = tablo === 'kumas_stok'
            /* Not: urun_adi/marka/renk/ebat/olcu/ana_grup/irsaliye_no kumas_stok'ta KOLON DEĞİL —
               bu değerler notlar içindeki [SEVK_*] etiketlerinden çözülür. Eskiden bunlar
               sorguya konduğu için sorgu tamamen hata veriyor ve fiş verisi hiç tazelenmiyordu. */
            ? 'id,stok_kodu,kumas_cinsi,firma,parti_no,kumas_rengi,cuval_rengi,araci_firma,miktar_kg,miktar_mt,cuval_sayisi,top_sayisi,notlar,islem_turu,kaynak_birim,lot_no,created_at,updated_by,siparis_id,kalem_idx,siparis_sno'
            : 'id,stok_kodu,iplik_no,iplik_cinsi,cins,marka,iplik_rengi,uretici_firma,araci_firma,miktar_kg,cuval_sayisi,cuval_rengi,notlar,islem_turu,kaynak_birim,created_at,updated_by,irsaliye_no,lot_no';
        const { data } = await sb.from(tablo).select(cols).in('id', hIds);
        if (!Array.isArray(data) || !data.length || typeof dataCache === 'undefined') {
            return muhasebeFisHareketleriCoz(fis);
        }
        const cacheKey = tablo === 'kumas_stok' ? 'kumas_stok' : 'iplik_stok';
        const prev = Array.isArray(dataCache[cacheKey]) ? dataCache[cacheKey] : [];
        const map = new Map(prev.map(r => [String(r.id), r]));
        data.forEach(t => {
            const id = String(t.id);
            map.set(id, { ...(map.get(id) || {}), ...t });
        });
        dataCache[cacheKey] = Array.from(map.values());
    } catch (e) { /* cache ile devam */ }
    return muhasebeFisHareketleriCoz(fis);
}

function muhasebeFisKalemMiktarYazi(k) {
    const mt = Math.abs(parseFloat(k?.mt)||0);
    const kg = Math.abs(parseFloat(k?.kg)||0);
    const ad = Math.abs(parseInt(k?.adet,10)||0);
    const parts = [];
    if (mt > 1e-9) parts.push(mt.toLocaleString('tr-TR',{maximumFractionDigits:2}) + ' mt');
    if (kg > 1e-9) parts.push(kg.toLocaleString('tr-TR',{maximumFractionDigits:2}) + ' kg');
    /* Dokuma Depo sevkinde sayı top değil ADET (adetle satılan kalemin adedi) */
    if (ad > 0)    parts.push(ad + (((mt > 1e-9 || kg > 1e-9) && !k?.dokuma_depo) ? ' top' : ' ad'));
    return parts.join(' · ') || '—';
}

/* ─── Dokuma Depo → Müşteri sevki: fişte mamül sevki gibi görünür (14.10.2026) ───
   Kullanıcı: "sevkiyat fişinde bütün detaylar görünmesine gerek yok; mamül depodan sevk ettiğimiz ürün nasıl
   görünüyorsa dokuma depodan sevk edilen de öyle görünsün". Defter satırı ([DD_V2]) kumaş hareketidir ama fişte
   tarak eni / sıklık / iplik sütunları çıkmaz: Sipariş · Stok kodu · Ürün · Ürün grubu · Renk · Ebat · Miktar.
   Ürün / renk / ebat siparişin kaleminden (Dokuma Depo ekranıyla aynı kaynak: 04 dokumaDepoKalemUrunBilgi,
   kumaş planında kumaşın adı); miktar önce siparişin BİRİMİYLE, yanında metre ("16 ad · 36 mt", "30 kg · 120 mt", "120 mt"). */
function muhasebeFisDokumaDepoSatiriMi(h) {
    const etiket = typeof ortakDepoSevkEtiket === 'function' ? ortakDepoSevkEtiket() : '[DD_V2]';
    return String(h?.notlar || '').includes(etiket);
}

function muhasebeFisDokumaDepoKalem(p, taban) {
    const t = (v) => String(v == null ? '' : v).trim();
    const ayni = (a, b) => t(a).toLocaleLowerCase('tr-TR') === t(b).toLocaleLowerCase('tr-TR');
    const { adet, mt, kg } = taban;
    const fromSip = muhasebeFisSiparisKaleminden(p);
    let kod = t(p?.stok_kodu), ad = '', renk = t(p?.kumas_rengi), ebat = '', grup = '', birim = '', ek = [];
    if (fromSip) {
        /* Kumaş planındaki kumaş ilk ürünün adıyla değil kumaşın adıyla görünür (Dokuma Depo satırıyla aynı) */
        const kb = typeof kumasPlaniKalemKumasi === 'function' ? kumasPlaniKalemKumasi(fromSip.sip, fromSip.ki) : null;
        const gorunen = kb ? kb.kalem : fromSip.k;
        const bilgi = typeof dokumaDepoKalemUrunBilgi === 'function'
            ? dokumaDepoKalemUrunBilgi(gorunen)
            : { ad: t(gorunen.ad || gorunen.urun), desen: '', ebat: t(gorunen.ebat || gorunen.olcu) };
        ad = [bilgi.ad, bilgi.desen].filter(Boolean).join(' · ');
        ebat = kb ? '' : bilgi.ebat;
        if (!renk) renk = t(gorunen.renk);
        grup = t(gorunen.grup || gorunen.urun_grubu || gorunen.urun_grup);
        const kalemKod = t((kb && kb.km && kb.km.kod) || gorunen.kod || gorunen.stok_kodu);
        if (kalemKod) kod = kalemKod;
        birim = typeof ortakKalemBirim === 'function' ? ortakKalemBirim(gorunen) : t(gorunen.birim).toUpperCase();
        /* metre siparişte "dokumada metreyle birlikte" işaretli birimler (15.10.2026, 36): fişte de metrenin yanında */
        ek = typeof ortakKalemEkBirim === 'function' ? ortakKalemEkBirim(gorunen) : [];
    }
    if (!ad) ad = t(p?.kumas_cinsi) || kod;
    /* Kodsuz kalemde defter satırının "kodu" ürün adının kendisidir — kod sütununda tekrar edilmez */
    if (kod && ayni(kod, ad)) kod = '';
    const kart = kod ? muhasebeFisKartBul(kod) : null;
    const mamulKart = kart && (typeof kumasKutuphanesiKartiMamulMu !== 'function' || kumasKutuphanesiKartiMamulMu(kart));
    if (mamulKart && typeof mamulTopluUrunDetayOlustur === 'function') {
        /* Stok kartı olan ürün mamül sevkindeki gibi yazılır: ad ve ürün grubu karttan (mamül kolundaki aynı kural) */
        const d = mamulTopluUrunDetayOlustur(kart);
        const dolu = (v) => { const s = t(v); return s && s !== '—' ? s : ''; };
        if (dolu(d.ad)) ad = dolu(d.ad);
        if (!ebat) ebat = dolu(d.ebat);
        if (!renk) renk = dolu(d.renk);
        if (!grup) grup = dolu(d.grup);
    } else if (kart && !grup) {
        grup = typeof kumasStokListeAnaGrup === 'function'
            ? t(kumasStokListeAnaGrup({ stok_kodu: kod, ana_grup: kart.ana_grup, urun_grubu: kart.urun_grubu }))
            : t(kart.urun_grubu || kart.ana_grup);
    }
    if (grup.toUpperCase() === 'MAMUL') grup = '';
    if (birim !== 'ADET' && birim !== 'MT' && birim !== 'KG') birim = adet > 0 ? 'ADET' : (kg > 1e-9 && !(mt > 1e-9) ? 'KG' : 'MT');
    /* Boyahane teslimi (E2): fişte "Boyahaneye teslim · <ürün>" — müşteri sevki gibi okunmasın. E3b: Simteks depodan tamir ([BOYA_TAMIR]) "Tamire · <kumaş>" (renk ayrı sütunda) */
    if (muhasebeFisBoyaSatiriMi(p)) ad = (/\[BOYA_TAMIR\]/i.test(String(p?.notlar || '')) ? 'Tamire · ' : 'Boyahaneye teslim · ') + (ad || kod || '—');
    return {
        depo_grup: 'KUMAS',
        dokuma_depo: true,
        birim,
        ek_birim: ek,
        siparis_no: taban.siparisNo,
        stok_kodu: kod || '—',
        urun_adi: ad || '—',
        urun_grubu: grup,
        kumas_cinsi: '', terbiye: '', tarak_eni: '', ham_en: '',
        atki_sikligi: '', cozgu_sikligi: '', atki_ipi: '', cozgu_ipi: '',
        renk, ebat,
        adet, mt, kg
    };
}

/** Kalemlerin hepsi Dokuma Depo sevki mi — öyleyse fiş mamül düzeninde çizilir. */
function muhasebeFisSadeMi(kalemler) {
    const ks = (kalemler || []).filter(Boolean);
    return ks.length > 0 && ks.every(k => k.dokuma_depo);
}

/** Tablo / PDF düzeni hangi depo grubuyla çizilecek (Dokuma Depo sevki → mamül düzeni). */
function muhasebeFisDuzenGrup(depoGrup, kalemler) {
    const g = String(depoGrup || '').toUpperCase();
    return g === 'KUMAS' && muhasebeFisSadeMi(kalemler) ? 'MAMUL' : g;
}

/** Fişin "Tip" yazısı: Mamül / Kumaş / İplik / Dokuma depo. */
function muhasebeFisTipEtiket(depoGrup, kalemler) {
    return muhasebeFisDuzenGrup(depoGrup, kalemler) !== String(depoGrup || '').toUpperCase()
        ? 'Dokuma depo'
        : muhasebeFisDepoGrupEtiket(depoGrup);
}

/** Dokuma Depo kaleminin fişteki miktarı — siparişin birimiyle tek sayı: { ad } | { mt } | { kg }. */
function muhasebeFisDokumaDepoMiktar(k) {
    const mt = Math.abs(parseFloat(k?.mt) || 0);
    const kg = Math.abs(parseFloat(k?.kg) || 0);
    const ad = Math.abs(parseInt(k?.adet, 10) || 0);
    const b = String(k?.birim || '').toUpperCase();
    /* Önce siparişin birimi, yanında metre (kullanıcı 14.10.2026: "metre de görülsün") */
    if (b === 'ADET' && ad > 0) return { ad, mt };
    if (b === 'KG' && kg > 1e-9) return { kg, mt };
    /* metre sipariş + ek birim (15.10.2026): işaretli kg / adet de yazılır ("120 mt · 30 kg") */
    const ek = Array.isArray(k?.ek_birim) ? k.ek_birim : [];
    if (b === 'MT' && mt > 1e-9 && ek.length) {
        return { mt, ...(ek.includes('KG') && kg > 1e-9 ? { kg } : {}), ...(ek.includes('ADET') && ad > 0 ? { ad } : {}), metreOnce: true };
    }
    if (mt > 1e-9) return { mt };
    if (kg > 1e-9) return { kg };
    return ad > 0 ? { ad } : {};
}

function muhasebeFisMiktarParcaYazi(m) {
    const s = (n) => n.toLocaleString('tr-TR', { maximumFractionDigits: 2 });
    const mt = m.mt > 1e-9 ? s(m.mt) + ' mt' : '';
    return [
        m.metreOnce ? mt : '',   /* metre sipariş + ek birim: önce siparişin birimi (metre) */
        m.ad > 0 ? m.ad + ' ad' : '',
        m.kg > 1e-9 ? s(m.kg) + ' kg' : '',
        m.metreOnce ? '' : mt
    ].filter(Boolean).join(' · ') || '—';
}

/** Fiş satırındaki miktar hücresi (depo hareket defteri muhasebeFisKalemMiktarYazi'yı kullanır). */
function muhasebeFisFisMiktarYazi(k) {
    return k?.dokuma_depo ? muhasebeFisMiktarParcaYazi(muhasebeFisDokumaDepoMiktar(k)) : muhasebeFisKalemMiktarYazi(k);
}

/* Kart araması TEK hesap boyunca hatırlanır (21.12.2026 hız: 713 fiş kurulurken aynı kartlar ~5.600 kez bütün kart
   listesinde baştan aranıyordu, ~5 sn). Hafıza yalnız senkron fn sürerken yaşar, bitince silinir — kalıcı kopya YOK,
   kart değişirse sonraki çizim yeni hâlini görür. */
let _muhasebeFisKartHafiza = null;
function muhasebeFisKartHafizayla(fn) {
    if (_muhasebeFisKartHafiza) return fn();
    _muhasebeFisKartHafiza = { kod: new Map(), dizin: new Map() };
    try { return fn(); } finally { _muhasebeFisKartHafiza = null; }
}
function muhasebeFisHatirla(tur, anahtar, ara) {
    const m = _muhasebeFisKartHafiza && _muhasebeFisKartHafiza[tur];
    if (!m) return ara(anahtar);
    if (!m.has(anahtar)) m.set(anahtar, ara(anahtar));
    return m.get(anahtar);
}

/* Yalnız KODLA kart (adla tahmin yok). */
function muhasebeFisKartKoddan(kod) {
    return muhasebeFisHatirla('kod', String(kod || '').trim(), muhasebeFisKartKoddanAra);
}
function muhasebeFisKartKoddanAra(k) {
    if (!k) return null;
    if (typeof kumasKutuphanesiKartBul === 'function') {
        const a = kumasKutuphanesiKartBul(k);
        if (a) return a;
    }
    if (typeof mamulTopluKartBul === 'function') {
        const a = mamulTopluKartBul(k);
        if (a) return a;
    }
    const u = k.toUpperCase();
    const list = typeof dataCache !== 'undefined' ? (dataCache.kumas_kutuphanesi || []) : [];
    return list.find(x =>
        String(x.stok_kodu || '').trim().toUpperCase() === u ||
        String(x.desen_kodu || '').trim().toUpperCase() === u
    ) || null;
}

/* Ürün adı ya da desen adı bu ada eşit olan kartlar. */
function muhasebeFisKartAdaylari(ad) {
    const n = String(ad || '').trim().toLocaleLowerCase('tr-TR');
    return (n && muhasebeFisHatirla('dizin', 'ad', muhasebeFisKartAdDizini).get(n)) || [];
}
/* ad (ürün ya da desen adı, küçük harf) → kartlar, kart listesinin sırasıyla */
function muhasebeFisKartAdDizini() {
    const dizin = new Map();
    const list = typeof dataCache !== 'undefined' ? (dataCache.kumas_kutuphanesi || []) : [];
    list.forEach(x => {
        new Set([x.urun_adi, x.desen_adi].map(v => String(v || '').trim().toLocaleLowerCase('tr-TR'))).forEach(n => {
            if (!n) return;
            if (!dizin.has(n)) dizin.set(n, []);
            dizin.get(n).push(x);
        });
    });
    return dizin;
}

/* Kod tutmazsa adla: ilk denk gelen kart (kumaş / Dokuma Depo satırları; mamül satırı muhasebeFisKartAdlaTek kullanır). */
function muhasebeFisKartBul(kod) {
    return muhasebeFisKartKoddan(kod) || muhasebeFisKartAdaylari(kod)[0] || null;
}

/* Adla kart — yalnız ad TEK ürüne denk geliyorsa (aynı desen + ürün adı); birden çok FARKLI ürüne denk geliyorsa null.
   10.11.2026, SF-2026-0508: canlıda 5 kartın ürün adı "BEZ" (peynir bezi sonsuz / raporlu, süt bezi ×2, astarlık);
   kartsız mamül sevkinde listede ilk denk gelen kart alınıyordu → SP813 peynir bezi fişte süt bezi göründü
   (kart listesinin sırası değişince başka ad). */
function muhasebeFisKartAdlaTek(ad) {
    const adaylar = muhasebeFisKartAdaylari(ad);
    if (!adaylar.length) return null;
    const anahtar = (x) => [x.desen_adi, x.urun_adi]
        .map(v => String(v || '').trim().toLocaleLowerCase('tr-TR')).join('|');
    const ilk = anahtar(adaylar[0]);
    return adaylar.every(x => anahtar(x) === ilk) ? adaylar[0] : null;
}

function muhasebeFisNotEtiket(notlar, etiket) {
    const m = String(notlar || '').match(new RegExp('\\[' + etiket + ':([^\\]]+)\\]', 'i'));
    return m ? String(m[1] || '').trim() : '';
}

function muhasebeFisSiparisKaleminden(p) {
    const not = String(p?.notlar || '');
    let sid = p?.siparis_id != null && p.siparis_id !== '' ? p.siparis_id : null;
    let ki = p?.kalem_idx != null && p.kalem_idx !== '' ? parseInt(p.kalem_idx, 10) : NaN;
    let m = not.match(/\[SEVK_MERKEZ_ADET:sip=([^\]|]+)\|k=(\d+)/i);
    if (m) {
        if (sid == null) sid = m[1];
        if (!Number.isFinite(ki)) ki = parseInt(m[2], 10);
    }
    m = not.match(/\[SEVK_GRID:([^\]|]+)\|(\d+)/i);
    if (m) {
        if (sid == null) sid = m[1];
        if (!Number.isFinite(ki)) ki = parseInt(m[2], 10);
    }
    if (sid == null || !Number.isFinite(ki) || ki < 0) return null;
    const sip = (typeof dataCache !== 'undefined' ? (dataCache.siparisler || []) : [])
        .find(s => String(s.id) === String(sid));
    if (!sip) return null;
    let kalemler = [];
    if (typeof uaSiparisKalemleriGetir === 'function') {
        kalemler = uaSiparisKalemleriGetir(sip) || [];
    } else if (typeof siparisListeKalemleriArr === 'function') {
        kalemler = siparisListeKalemleriArr(sip);
    }
    let n = 0;
    while (typeof kalemler === 'string' && n < 4) {
        try { kalemler = JSON.parse(kalemler); } catch (e) { break; }
        n++;
    }
    if (!Array.isArray(kalemler) || !kalemler[ki]) return null;
    return { sip, k: kalemler[ki], ki };
}

function muhasebeFisKalemFromPayload(p, depoGrup) {
    let kod  = String(p?.stok_kodu || '').trim();
    let adet = Math.round(muhasebeFisSayiAbs(p?.cuval_sayisi));
    if (!adet) adet = Math.round(muhasebeFisSayiAbs(p?.top_sayisi));
    let mt   = muhasebeFisSayiAbs(p?.miktar_mt);
    let kg   = muhasebeFisSayiAbs(p?.miktar_kg);
    // Bazı kayıtlarda miktar yalnızca notta kalır
    if (mt <= 1e-9 && p?.notlar) {
        const mMt = String(p.notlar).match(/\[(?:MT|METRE|MIKTAR_MT):([^\]]+)\]/i);
        if (mMt) mt = muhasebeFisSayiAbs(mMt[1]);
    }
    if (kg <= 1e-9 && p?.notlar) {
        const mKg = String(p.notlar).match(/\[(?:KG|MIKTAR_KG):([^\]]+)\]/i);
        if (mKg) kg = muhasebeFisSayiAbs(mKg[1]);
    }
    if (!adet && p?.notlar) {
        const mAd = String(p.notlar).match(/\[(?:AD|ADET|TOP):([^\]]+)\]/i);
        if (mAd) adet = Math.round(muhasebeFisSayiAbs(mAd[1]));
    }
    const gRaw = String(depoGrup || '').toUpperCase();
    const grup = gRaw === 'KUMAS' ? 'KUMAS' : (gRaw === 'IPLIK' ? 'IPLIK' : 'MAMUL');
    /* Sipariş no HAM hareket satırından (p) çözülür: siparis_sno / siparis_id / not
       etiketleri / SIP-… stok kodu burada duruyor. Aşağıda kurulan kalem nesnesi bu
       alanları taşımadığı için hesap burada yapılıp siparis_no olarak aktarılır. */
    const siparisNo = typeof muhasebeFisSiparisNo === 'function' ? muhasebeFisSiparisNo(p) : '';
    let kart = muhasebeFisKartBul(kod);

    if (grup === 'IPLIK') {
        /* Boyahane teslimi / tamiri (E4, [BOYA_GRUP:…] — ORTAK kural; kumaşta Genel Depo kalıbı): fişte "Boyahaneye teslim · <iplik>" ([BOYA_TAMIR] → "Tamire · <iplik>");
           Müşterinin boyahanesine giden iplik ([SEVK_YER:BOYAHANE][BOYAHANE_TESLIM:MUSTERI], [BOYA_GRUP:] yok) NORMAL dış çıkış fişi */
        const boyaOn = muhasebeFisBoyaSatiriMi(p) ? (/\[BOYA_TAMIR\]/i.test(String(p?.notlar || '')) ? 'Tamire · ' : 'Boyahaneye teslim · ') : '';
        return {
            depo_grup: 'IPLIK',
            siparis_no: siparisNo,
            stok_kodu: kod,
            urun_adi: boyaOn + String(p?.iplik_no || p?.urun_adi || p?.cins || kod).trim(),
            urun_grubu: String(p?.marka || '').trim(),
            kumas_cinsi: String(p?.cins || '').trim(),
            terbiye: '',
            tarak_eni: '',
            ham_en: '',
            atki_sikligi: '',
            cozgu_sikligi: '',
            atki_ipi: '',
            cozgu_ipi: '',
            renk: String(p?.renk || '').trim(),
            ebat: '',
            adet, mt, kg
        };
    }

    if (grup === 'KUMAS' && muhasebeFisDokumaDepoSatiriMi(p)) {
        return muhasebeFisDokumaDepoKalem(p, { siparisNo, adet, mt, kg });
    }

    if (grup === 'KUMAS') {
        const varyantKart = typeof kumasStokListeVaryantKartBul === 'function'
            ? kumasStokListeVaryantKartBul(kod, p?.renk || p?.kumas_rengi)
            : kart;
        const anaKod = typeof kumasAnaKodBul === 'function' ? kumasAnaKodBul(kod) : kod;
        const anaKart = typeof kumasAnaKayitBul === 'function' ? kumasAnaKayitBul(anaKod) : null;
        const kaynakKart = varyantKart || kart || null;
        const bazKart = anaKart || kaynakKart || null;
        const tekKaynak = bazKart || p;
        const tek = typeof kumasKartTeknikDetay === 'function' ? kumasKartTeknikDetay(tekKaynak) : {};
        const terbiye = typeof kumasStokListeTerbiyeTur === 'function'
            ? kumasStokListeTerbiyeTur({ ...(bazKart || {}), ...(kaynakKart || {}), ...(p || {}), stok_kodu: kod })
            : String(kaynakKart?.terbiye || bazKart?.terbiye || p?.terbiye || '').trim();
        const kumasCinsi = String(
            bazKart?.kumas_cinsi || kaynakKart?.kumas_cinsi || p?.kumas_cinsi || ''
        ).trim();
        const desenAdi = String(bazKart?.desen_adi || kaynakKart?.desen_adi || p?.desen_adi || '').trim();
        const urunAlan = String(bazKart?.urun_adi || kaynakKart?.urun_adi || p?.urun_adi || '').trim();
        let urunAdi = desenAdi;
        const boyaliMi = typeof kumasVaryantNoBul === 'function'
            ? kumasVaryantNoBul(kod) > 0
            : /^(?:SM|NU)-?\d+-\d+$/i.test(kod);
        if (!urunAdi && urunAlan) {
            const ayniCins = kumasCinsi
                && urunAlan.toLocaleLowerCase('tr-TR') === kumasCinsi.toLocaleLowerCase('tr-TR');
            /* Boyalıda ürün=cins tekrarını gizle; hamda eski gibi göster */
            urunAdi = (ayniCins && boyaliMi) ? '' : urunAlan;
        }
        if (!urunAdi && typeof stokKartListeAdMetni === 'function' && bazKart) {
            const ad = String(stokKartListeAdMetni(bazKart, '') || '').trim();
            if (ad && (!boyaliMi || !kumasCinsi || ad.toLocaleLowerCase('tr-TR') !== kumasCinsi.toLocaleLowerCase('tr-TR'))) {
                urunAdi = ad;
            }
        }
        if (!urunAdi && !boyaliMi) urunAdi = desenAdi || urunAlan || kumasCinsi || kod;
        /* Ürün = kumaş cinsi (ör. ikisi de ARMÜR) boyalıda ürün kolonunu boş bırak; ayırt edici renk gösterilir */
        let renk = '';
        if (typeof kumasKartRenkOku === 'function' && kaynakKart) renk = String(kumasKartRenkOku(kaynakKart) || '').trim();
        if (!renk && typeof kumasStokListeRenkOku === 'function') {
            renk = String(kumasStokListeRenkOku({ ...(p || {}), ...(kaynakKart || {}), stok_kodu: kod }) || '').trim();
        }
        if (!renk) renk = String(p?.renk || p?.kumas_rengi || '').trim();
        if (!renk) {
            renk = muhasebeFisNotEtiket(p?.notlar, 'SEVK_RENK')
                || muhasebeFisNotEtiket(p?.notlar, 'RENK')
                || '';
        }
        let renkKodu = '';
        if (typeof kumasKartRenkKoduOku === 'function' && kaynakKart) {
            renkKodu = String(kumasKartRenkKoduOku(kaynakKart) || '').trim();
        }
        if (!renkKodu && typeof kumasStokListeRenkKoduOku === 'function') {
            renkKodu = String(kumasStokListeRenkKoduOku({ ...(p || {}), stok_kodu: kod }) || '').trim();
        }
        if (!renkKodu) renkKodu = muhasebeFisNotEtiket(p?.notlar, 'RENK_KOD') || muhasebeFisNotEtiket(p?.notlar, 'RKOD') || '';
        const renkGoster = [renk, renkKodu].filter((v, i, a) => v && a.indexOf(v) === i).join(' · ');
        const anaGrup = typeof kumasStokListeAnaGrup === 'function'
            ? kumasStokListeAnaGrup({ stok_kodu: kod, ana_grup: bazKart?.ana_grup || kart?.ana_grup, urun_grubu: bazKart?.urun_grubu || kart?.urun_grubu })
            : String(bazKart?.ana_grup || kart?.ana_grup || '').trim();
        /* Genel Depo'dan Boyahane teslimi (E2, siparişsiz satır): fişte "Boyahaneye teslim · <kumaş>"; E3c: Genel Depo'dan tamir ([BOYA_TAMIR]) "Tamire · <kumaş>" */
        if (muhasebeFisBoyaSatiriMi(p)) urunAdi = (/\[BOYA_TAMIR\]/i.test(String(p?.notlar || '')) ? 'Tamire · ' : 'Boyahaneye teslim · ') + (urunAdi || kumasCinsi || kod || '—');
        return {
            depo_grup: 'KUMAS',
            siparis_no: siparisNo,
            stok_kodu: kod,
            urun_adi: urunAdi,
            urun_grubu: anaGrup,
            kumas_cinsi: kumasCinsi,
            terbiye: terbiye || '',
            tarak_eni: tek.tarak_eni || p?.tarak_eni || '',
            ham_en: (typeof kumasAlan === 'function' ? kumasAlan(tekKaynak, 'ham_en', '') : '') || String(bazKart?.ham_en || kaynakKart?.ham_en || p?.ham_en || '').trim(),
            atki_sikligi: tek.atki_sikligi || '',
            cozgu_sikligi: tek.cozgu_sikligi || '',
            atki_ipi: tek.atki_ipi || '',
            cozgu_ipi: tek.cozgu_ipi || '',
            renk: renkGoster,
            renk_kodu: renkKodu,
            ebat: '',
            adet, mt, kg
        };
    }

    /* Mamül satırında kart adla TAHMİN EDİLMEZ (ad birden çok farklı ürüne denk gelebilir) */
    kart = muhasebeFisKartKoddan(kod) || muhasebeFisKartAdlaTek(kod);
    let ad = String(p?.urun_adi || p?.kumas_cinsi || kod || '').trim();
    if ((!ad || ad === kod) && p?.notlar) {
        const mUrun = String(p.notlar).match(/\[SEVK_URUN:([^\]]+)\]/i);
        if (mUrun && mUrun[1].trim()) ad = mUrun[1].trim();
    }
    const notRenkSerbest = (() => {
        const tagged = muhasebeFisNotEtiket(p?.notlar, 'SEVK_RENK');
        if (tagged) return tagged;
        const m = String(p?.notlar || '').match(/(?:^|[·\s])Renk\s+([^·\[]+)/i);
        return m ? String(m[1] || '').trim() : '';
    })();
    let ebat = String(p?.ebat || p?.olcu || muhasebeFisNotEtiket(p?.notlar, 'SEVK_EBAT') || '').trim();
    let renk = String(p?.renk || p?.kumas_rengi || notRenkSerbest || '').trim();
    let urunGrubu = String(p?.urun_grubu || p?.ana_grup || muhasebeFisNotEtiket(p?.notlar, 'SEVK_GRUP') || '').trim();
    if (urunGrubu.toUpperCase() === 'MAMUL') urunGrubu = '';
    const fromSip = muhasebeFisSiparisKaleminden(p);
    if (fromSip) {
        const sk = fromSip.k;
        const sipAd = String(sk.ad || sk.urun_adi || '').trim();
        if (sipAd && (!ad || ad === kod)) ad = sipAd;
        if (!renk) {
            renk = String((typeof uaKalemRenkGetir === 'function' ? uaKalemRenkGetir(sk) : sk.renk) || '').trim();
        }
        if (!ebat) {
            ebat = String((typeof uaKalemEbatGetir === 'function' ? uaKalemEbatGetir(sk) : (sk.ebat || sk.olcu)) || '').trim();
        }
        if (!urunGrubu) {
            urunGrubu = String(sk.grup || sk.urun_grubu || sk.urun_grup || '').trim();
        }
        const gercekKod = String(sk.kod || sk.stok_kodu || '').trim();
        const kodUrunleAyni = kod && ad && kod.toLocaleLowerCase('tr-TR') === ad.toLocaleLowerCase('tr-TR');
        if (gercekKod && (!kod || kodUrunleAyni || /^SEVK-KODSUZ/i.test(kod))) {
            kod = gercekKod;
        }
    }
    if (!kart && ad) {
        const kartAd = muhasebeFisKartKoddan(ad) || muhasebeFisKartAdlaTek(ad);
        if (kartAd) kart = kartAd;
        else if (fromSip && muhasebeFisKartAdaylari(ad).length) {
            /* Ad birden çok farklı ürüne denk geliyor: siparişin kalemindeki kart kodu karar verir (yoksa kart yok, ad hareketten) */
            const kalemKart = muhasebeFisKartKoddan(fromSip.k.kod || fromSip.k.stok_kodu);
            if (kalemKart) kart = kalemKart;
        }
    }
    if (kart && typeof mamulTopluUrunDetayOlustur === 'function') {
        const d = mamulTopluUrunDetayOlustur(kart);
        const dAd = String(d.ad || '').trim();
        if (dAd && dAd !== '—') ad = dAd;
        const dEbat = String(d.ebat || '').trim();
        const dRenk = String(d.renk || '').trim();
        const dGrup = String(d.grup || '').trim();
        if (!ebat && dEbat && dEbat !== '—') ebat = dEbat;
        if (!renk && dRenk && dRenk !== '—') renk = dRenk;
        if (!urunGrubu && dGrup && dGrup !== '—') urunGrubu = dGrup;
        const kartKod = String(kart.stok_kodu || kart.desen_kodu || '').trim();
        const kodUrunleAyni = kod && ad && kod.toLocaleLowerCase('tr-TR') === ad.toLocaleLowerCase('tr-TR');
        if (kartKod && (!kod || kodUrunleAyni || /^SEVK-KODSUZ/i.test(kod))) {
            kod = kartKod;
        }
    }
    return {
        depo_grup: 'MAMUL',
        siparis_no: siparisNo,
        stok_kodu: kod || '—',
        urun_adi: ad || kod || '—',
        urun_grubu: urunGrubu,
        kumas_cinsi: '',
        terbiye: '',
        tarak_eni: '',
        ham_en: '',
        atki_sikligi: '',
        cozgu_sikligi: '',
        atki_ipi: '',
        cozgu_ipi: '',
        renk, ebat,
        adet, mt, kg
    };
}

function muhasebeFisHareketlerdenOlustur() {
    return muhasebeFisKartHafizayla(muhasebeFisHareketlerdenKur);
}
function muhasebeFisHareketlerdenKur() {
    const stok = typeof dataCache !== 'undefined' ? (dataCache.kumas_stok || []) : [];
    const iplik = typeof dataCache !== 'undefined' ? (dataCache.iplik_stok || []) : [];
    const mamulGruplar = muhasebeFisHareketGruplarOlustur(stok.filter(muhasebeFisMamulCikisHareketiMi), 'MAMUL');
    const kumasGruplar = muhasebeFisHareketGruplarOlustur(stok.filter(muhasebeFisKumasCikisHareketiMi), 'KUMAS');
    const iplikGruplar = muhasebeFisHareketGruplarOlustur(iplik.map(muhasebeFisIplikSatiri).filter(muhasebeFisIplikCikisHareketiMi), 'IPLIK');
    return [...mamulGruplar, ...kumasGruplar, ...iplikGruplar]
        .sort((a, b) => (Date.parse(b.created_at)||0) - (Date.parse(a.created_at)||0));
}

function muhasebeFisHareketGruplarOlustur(kayitlar, depoGrup) {
    const gruplar = new Map();
    (kayitlar || []).forEach(h => {
        const key = muhasebeFisHareketGrupAnahtari(h);
        if (!gruplar.has(key)) gruplar.set(key, []);
        gruplar.get(key).push(h);
    });
    const prefix = depoGrup === 'KUMAS' ? 'mf-hk-' : (depoGrup === 'IPLIK' ? 'mf-hi-' : 'mf-h-');
    const noHarf = depoGrup === 'KUMAS' ? 'K' : (depoGrup === 'IPLIK' ? 'I' : 'H');
    const out = [];
    gruplar.forEach(rows => {
        rows.sort((a, b) => (Date.parse(a.created_at)||0) - (Date.parse(b.created_at)||0));
        const first = rows[0];
        const ids   = rows.map(r => r.id).filter(id => id != null && id !== '');
        const kalemler = (() => {
            const raw = rows.map(r => muhasebeFisKalemFromPayload(r, depoGrup));
            const dolu = raw.filter(muhasebeFisKalemDoluMu);
            return dolu.length ? dolu : raw.filter(muhasebeFisKalemGosterilebilirMi);
        })();
        const yil   = first.created_at ? new Date(first.created_at).getFullYear() : new Date().getFullYear();
        const idParca = String(ids[0]||Date.parse(first.created_at)||Date.now()).replace(/[^a-zA-Z0-9]/g,'').slice(-10);
        const teslimTur  = typeof depoNotlarTeslimOku  === 'function' ? depoNotlarTeslimOku(first.notlar)  : '';
        const notlarSade = (() => {
            const temizle = (raw) => {
                let t = typeof depoNotlarStripMeta === 'function' ? depoNotlarStripMeta(raw || '') : String(raw || '');
                t = muhasebeFisNotlarCekiMetniTemizle(t);
                /* Dokuma Depo defter satırının iç izi ("[DOKUMA_DEPO_SEVK][DD_V2] KD:… · saat · kişi") fiş notu değildir */
                if (muhasebeFisDokumaDepoSatiriMi({ notlar: raw }) || muhasebeFisBoyaSatiriMi({ notlar: raw })) {
                    /* Boyahane teslimi (E2) de aynı iz yazısını taşır ("KD:boya<hareket> · saat · kişi"; Genel Depo satırında [DD_V2] yok) */
                    /* ':' taşıyan etiketleri (BOYA_GRUP / HAREKET / IS, PARTI, SEVK_YER) depoNotlarStripMeta siler; taşımayanlar burada */
                    t = t.replace(/\[DOKUMA_DEPO_SEVK\]|\[DD_V2\]|\[DD_BOYALI\]|\[BOYA_IADE\]|\[BOYA_TAMIR\]|\[K2\]/gi, '').replace(/KD:\S+\s*·[^\[\n]*/g, '').trim();
                }
                return t;
            };
            const uniq = [];
            rows.forEach(r => {
                const t = temizle(r.notlar);
                if (t && !uniq.includes(t)) uniq.push(t);
            });
            return uniq.join(' · ');
        })();
        // İrsaliye no: irsaliye_no kolonundan veya notlar içindeki [IRS:...] tag'inden oku
        const mfIrsOku = (h) => {
            if (String(h.irsaliye_no||'').trim()) return String(h.irsaliye_no).trim();
            const m = String(h.notlar||'').match(/\[IRS:([^\]]+)\]/i);
            return m ? m[1].trim() : '';
        };
        const irsaliyeNo = (rows.map(mfIrsOku).find(v => v)) || '';
        out.push(muhasebeFisNormalize({
            id:           prefix + idParca,
            fis_no:       `MF-${yil}-${noHarf}${idParca}`,
            created_at:   first.created_at || new Date().toISOString(),
            depo_grup:    depoGrup,
            musteri:      String(first.firma||'').toUpperCase(),
            teslim_alan:  muhasebeFisNotMetaOku(first.notlar,'TESLIM_ALAN'),
            teslim_tel:   muhasebeFisNotMetaOku(first.notlar,'TESLIM_TEL'),
            /* iplikte aracı firma firmanın kendisidir (plaka değil) */
            plaka:        muhasebeFisNotMetaOku(first.notlar,'PLAKA') || (depoGrup === 'IPLIK' ? '' : String(first.araci_firma||'').toUpperCase()),
            sofor:        muhasebeFisNotMetaOku(first.notlar,'SOFOR'),
            teslim_adres: muhasebeFisNotMetaOku(first.notlar,'TESLIM_ADRES'),
            irsaliye_no:  irsaliyeNo,
            notlar:       notlarSade,
            kalemler,
            hareket_ids:  ids,
            created_by:   first.updated_by || ''
        }));
    });
    return out.filter(Boolean);
}

/* ─── Entegrasyon: çıkış kaydı sonrası türetilmiş fişi bul (yinelenmez) ─── */

function muhasebeFisCikisSonrasiBul({ depoGrup, hareketIds, payloads }) {
    _muhasebeFisCache = muhasebeFisHareketlerdenOlustur();
    const grup = String(depoGrup || '').toUpperCase();
    const ids = new Set((hareketIds || []).filter(id => id != null && id !== '').map(String));
    if (ids.size) {
        const hit = (_muhasebeFisCache || []).find(f =>
            String(f.depo_grup || '').toUpperCase() === grup
            && (f.hareket_ids || []).some(id => ids.has(String(id)))
        );
        if (hit) return hit;
    }
    const firma = String(payloads?.[0]?.firma || '').trim().toUpperCase();
    if (!firma) return null;
    const now = Date.now();
    return (_muhasebeFisCache || []).find(f =>
        String(f.depo_grup || '').toUpperCase() === grup
        && String(f.musteri || '').toUpperCase() === firma
        && Math.abs((Date.parse(f.created_at) || 0) - now) < 180000
    ) || null;
}

async function muhasebeFisMamulCikisKaydet({ payloads, hareketIds }) {
    if (!payloads || !payloads.length) return null;
    const payloadCikis = payloads.some(p => muhasebeFisCikisTipiMi(p) === true);
    if (!payloadCikis && typeof movementType !== 'undefined' && movementType !== 'ÇIKIŞ') return null;
    return muhasebeFisCikisSonrasiBul({ depoGrup: 'MAMUL', hareketIds, payloads });
}

async function muhasebeFisKumasCikisKaydet({ payloads, hareketIds }) {
    if (!payloads || !payloads.length) return null;
    const payloadCikis = payloads.some(p => muhasebeFisCikisTipiMi(p) === true);
    if (!payloadCikis && typeof movementType !== 'undefined' && movementType !== 'ÇIKIŞ') return null;
    return muhasebeFisCikisSonrasiBul({ depoGrup: 'KUMAS', hareketIds, payloads });
}

async function muhasebeFisIplikCikisKaydet({ payloads, hareketIds }) {
    if (!payloads || !payloads.length) return null;
    const payloadCikis = payloads.some(p => muhasebeFisCikisTipiMi(p) === true);
    if (!payloadCikis && typeof movementType !== 'undefined' && movementType !== 'ÇIKIŞ') return null;
    return muhasebeFisCikisSonrasiBul({ depoGrup: 'IPLIK', hareketIds, payloads });
}

/* ─── Filtre ─── */

function muhasebeFisFiltreIlkYukle() {
    if (_muhasebeFisFiltre && _muhasebeFisFiltre._yuklu) return;
    try {
        const s = localStorage.getItem('erp_mf_filtre_v1');
        if (s) { const p = JSON.parse(s); if (p && typeof p === 'object') muhasebeFisFiltreYukle({ q:'', tip:'HEPSİ', bas:'', bit:'', ...p }); }
    } catch {}
    _muhasebeFisFiltre._yuklu = true;
}

function muhasebeFisFiltreKaydet() {
    try { localStorage.setItem('erp_mf_filtre_v1', JSON.stringify({ q: _muhasebeFisFiltre.q||'', tip: _muhasebeFisFiltre.tip||'HEPSİ', bas: _muhasebeFisFiltre.bas||'', bit: _muhasebeFisFiltre.bit||'' })); } catch {}
}

function muhasebeFisFiltreOku() { return _muhasebeFisFiltre || { q:'', tip:'HEPSİ', bas:'', bit:'' }; }

function muhasebeFisFiltreYukle(partial) {
    _muhasebeFisFiltre = { ..._muhasebeFisFiltre, ...partial };
    const valid = ['HEPSİ', 'MAMUL', 'KUMAS', 'IPLIK', 'DOKUMA'];   /* DOKUMA eksikti: "Dokuma depo" seçimi sessizce Tümü'ye dönüyordu (04.11 görsel oturum) */
    const tip = String(_muhasebeFisFiltre.tip || 'HEPSİ').toUpperCase();
    _muhasebeFisFiltre.tip = valid.includes(tip) ? tip : 'HEPSİ';
}

function muhasebeFisTarihGun(iso) {
    const d = iso ? new Date(iso) : null;
    if (!d || !Number.isFinite(d.getTime())) return '';
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
}

function muhasebeFisFiltreUygula(list, f) {
    f = f || {};
    const q = erpAramaKatla(String(f.q || '').trim());
    const tip = String(f.tip || 'HEPSİ').toUpperCase();
    return (list || []).filter(fis => {
        /* "Dokuma depo" = Dokuma Depo'dan müşteriye sevk fişleri (kumaş hareketi ama ayrı tip; Kumaş süzgecinde çıkmaz) */
        if (tip && tip !== 'HEPSİ') {
            const dokuma = String(fis.depo_grup || '').toUpperCase() === 'KUMAS' && muhasebeFisSadeMi(fis.kalemler);
            if (tip === 'DOKUMA' ? !dokuma : (dokuma || String(fis.depo_grup || '').toUpperCase() !== tip)) return false;
        }
        if (f.bas || f.bit) {
            const gun = muhasebeFisTarihGun(fis.created_at);
            if (f.bas && gun && gun < f.bas) return false;
            if (f.bit && gun && gun > f.bit) return false;
            if ((f.bas || f.bit) && !gun) return false;
        }
        if (q) {
            const blob = erpAramaKatla([
                muhasebeFisSfNo(fis), fis.fis_no, fis.musteri, fis.teslim_alan, fis.plaka, fis.sofor,
                fis.irsaliye_no, fis.depo_grup, fis.created_by, fis.notlar,
                muhasebeFisDepoGrupEtiket(fis.depo_grup),
                ...(fis.kalemler || []).map(k => [k.stok_kodu, k.urun_adi, k.urun_grubu, k.kumas_cinsi, k.terbiye, k.renk, k.ebat].join(' '))
            ].join(' '));
            if (!blob.includes(q)) return false;
        }
        return true;
    });
}

function muhasebeFisListeLimitSifirla() {
    _muhasebeFisListeLimit = muhasebeFisSayfaAdim();
}

async function muhasebeFisDahaFazlaGoster() {
    const list = document.getElementById('main-list');
    if (!list) return;
    const filt = _muhasebeFisFiltre || { q:'', tip:'HEPSİ', bas:'', bit:'' };
    const filtered = muhasebeFisFiltreUygula(_muhasebeFisCache || [], filt);
    const nextLimit = _muhasebeFisListeLimit + muhasebeFisSayfaAdim();

    if (nextLimit <= filtered.length) {
        _muhasebeFisListeLimit = nextLimit;
        muhasebeFisListeGovdeYaz(list, _muhasebeFisCache || [], { scrollAnchor: 'mf-daha-fazla-wrap' });
        return;
    }

    if (_muhasebeFisStokKaynak?.tamMi) {
        _muhasebeFisListeLimit = filtered.length || nextLimit;
        muhasebeFisListeGovdeYaz(list, _muhasebeFisCache || [], { scrollAnchor: 'mf-daha-fazla-wrap' });
        return;
    }

    const btn = document.getElementById('mf-daha-fazla-btn');
    if (btn) {
        btn.disabled = true;
        btn.textContent = 'Yükleniyor…';
    }
    try {
        await muhasebeFisleriYukle({ eski: true });
        const filtered2 = muhasebeFisFiltreUygula(_muhasebeFisCache || [], filt);
        _muhasebeFisListeLimit = Math.min(nextLimit, filtered2.length || nextLimit);
    } catch (e) {
        console.warn('[MF] daha fazla yükleme:', e?.message || e);
    }
    muhasebeFisListeGovdeYaz(list, _muhasebeFisCache || [], { scrollAnchor: 'mf-daha-fazla-wrap' });
}

function muhasebeFisFiltreYenile() {
    const oku = (typeof stokListeFiltreOku === 'function')
        ? stokListeFiltreOku('mf-filtre', _muhasebeFisFiltre)
        : {
            q: document.getElementById('mf-filtre-ara')?.value || '',
            tip: document.getElementById('mf-filtre-tip')?.value || 'HEPSİ',
            bas: document.getElementById('mf-filtre-bas')?.value || '',
            bit: document.getElementById('mf-filtre-bit')?.value || ''
        };
    muhasebeFisFiltreYukle(oku);
    muhasebeFisFiltreKaydet();
    muhasebeFisListeLimitSifirla();
    muhasebeFisListeGovdeYaz(document.getElementById('main-list'), _muhasebeFisCache || []);
}

function muhasebeFisTipSec(kod) {
    muhasebeFisFiltreYukle({ tip: String(kod || 'HEPSİ') });
    muhasebeFisFiltreKaydet();
    muhasebeFisListeLimitSifirla();
    muhasebeFisListeGovdeYaz(document.getElementById('main-list'), _muhasebeFisCache || []);
}
try { window.muhasebeFisTipSec = muhasebeFisTipSec; } catch (e) {}

function muhasebeFisFiltreleriSifirla() {
    muhasebeFisFiltreYukle({ q:'', tip:'HEPSİ', bas:'', bit:'' });
    muhasebeFisFiltreKaydet();
    muhasebeFisListeLimitSifirla();
    muhasebeFisListeGovdeYaz(document.getElementById('main-list'), _muhasebeFisCache || []);
}

/* ─── Satır açma/kapama ─── */

function muhasebeFisSatirAcikMi(id) { return !!_muhasebeFisAcik[String(id||'')]; }

function muhasebeFisSatirToggle(id) {
    const key = String(id||'');
    if (!key) return;
    _muhasebeFisAcik[key] = !_muhasebeFisAcik[key];
    const acik = !!_muhasebeFisAcik[key];
    const el = document.getElementById('mf-detay-' + key);
    if (el) {
        let cell = el.tagName === 'TR' ? (el.querySelector('td') || null) : el;
        if (el.tagName === 'TR' && !cell) {
            cell = document.createElement('td');
            cell.colSpan = 7;
            el.appendChild(cell);
        }
        const hedef = cell || el;
        if (acik && !String(hedef.innerHTML || '').trim()) {
            const f = (_muhasebeFisCache||[]).find(x => String(x.id) === key);
            hedef.innerHTML = f ? muhasebeFisSatirDetay(f) : '';
        }
        el.style.display = acik ? '' : 'none';
        el.classList.toggle('is-open', acik);
    }
    const row = document.getElementById('mf-row-' + key);
    if (row) row.classList.toggle('is-open', acik);
    const chev = document.getElementById('mf-chev-' + key);
    if (chev && !chev.querySelector('svg')) chev.textContent = acik ? '▾' : '▸';   /* masaüstünde simge CSS ile döner */
}

function muhasebeFisGecmisToggle() {
    _muhasebeFisGecmisAcik = !_muhasebeFisGecmisAcik;
    const body = document.getElementById('mf-gecmis-body');
    const sec  = document.getElementById('mf-gecmis-section');
    if (body) body.style.display = _muhasebeFisGecmisAcik ? '' : 'none';
    if (sec)  sec.classList.toggle('is-open', _muhasebeFisGecmisAcik);
}

/* ─── Teslim formu ─── */

function muhasebeFisTeslimFormOku() {
    const g = id => document.getElementById(id)?.value?.trim() || '';
    return {
        musteri:      g('val-afirma').toUpperCase(),
        teslim_alan:  g('val-teslim-alan').toUpperCase(),
        teslim_tel:   g('val-teslim-tel'),
        plaka:        g('val-plaka').toUpperCase(),
        sofor:        g('val-sofor').toUpperCase(),
        teslim_adres: g('val-teslim-adres'),
        irsaliye_no:  g('val-irs-toplu') || g('val-irs'),
        notlar:       g('val-notlar-toplu') || g('val-notlar')
    };
}

/* ─── Çeki listesi overlay ─── */

async function muhasebeFisCekiGoster(fisId) {
    _muhasebeFisCekiAktif = fisId;
    if (!(_muhasebeFisCache||[]).length) await muhasebeFisleriYukle();
    const fis = muhasebeFisBul(fisId);
    if (!fis) { if (typeof erpToast === 'function') erpToast('Fiş bulunamadı', 'error'); return; }

    await muhasebeFisHareketleriTazele(fis);
    await muhasebeFisKaliciNoYukle([fis], { bekle: 2000 });
    const hareketler = muhasebeFisHareketleriCoz(fis);

    // Kumaş: tüm çekiler tek listede; renk değişince araya renk adı + stok kodu satırı
    if (fis.depo_grup === 'KUMAS' && hareketler.length) {
        const allSatirlar = [];
        let topNo = 0;
        let sumMt = 0;
        let sumKg = 0;
        let renkSay = 0;
        let oncekiVar = false;
        for (const cekiH of hareketler) {
            const satirlar = muhasebeFisCekiSatirlariUret(cekiH);
            if (!satirlar || !satirlar.length) continue;
            const kalem = muhasebeFisKalemFromPayload(cekiH, 'KUMAS') || {};
            const renkAd = String(kalem.renk || '').trim();
            const stokKod = String(kalem.stok_kodu || cekiH.stok_kodu || '').trim();
            const etiket = [renkAd, stokKod].filter(Boolean).join(' · ')
                || String(kalem.urun_adi || kalem.kumas_cinsi || '').trim()
                || 'Kalem';
            if (oncekiVar) {
                allSatirlar.push({ tip: 'ayrac', etiket });
            }
            oncekiVar = true;
            renkSay++;
            satirlar.forEach(s => {
                const mt = parseFloat(s.mt) || 0;
                const kg = parseFloat(s.kg) || 0;
                sumMt += mt;
                sumKg += kg;
                topNo++;
                allSatirlar.push({ no: topNo, mt, kg });
            });
        }
        if (allSatirlar.length) {
            const mtYazi = sumMt > 1e-9
                ? sumMt.toLocaleString('tr-TR', { maximumFractionDigits: 2 }) + ' mt'
                : '';
            const kgYazi = sumKg > 1e-9
                ? sumKg.toLocaleString('tr-TR', { maximumFractionDigits: 2 }) + ' kg'
                : '';
            const urunSatir = [
                topNo + ' top',
                mtYazi,
                kgYazi,
                renkSay > 1 ? (renkSay + ' renk') : ''
            ].filter(Boolean).join(' · ');
            const meta = {
                musteri: fis.musteri,
                teslim: fis.teslim_alan || muhasebeFisNotMetaOku(hareketler[0]?.notlar, 'TESLIM_ALAN'),
                plaka: fis.plaka
                    || muhasebeFisNotMetaOku(hareketler[0]?.notlar, 'PLAKA')
                    || String(hareketler[0]?.araci_firma || '').toUpperCase(),
                urunSatir,
                baslik: urunSatir
            };
            if (typeof kumasCekiGosterSatirlar === 'function') {
                kumasCekiGosterSatirlar(allSatirlar, meta);
                return;
            }
            if (typeof kumasCekiGoster === 'function') {
                const tag = '[CEKI:' + allSatirlar
                    .filter(s => s && s.tip !== 'ayrac')
                    .map(s => `${s.no}:${s.mt || 0}:${s.kg || 0}`).join('|') + ']';
                kumasCekiGoster(tag, meta);
                return;
            }
        }
    }

    // Mamül / iplik veya çeki üretilemeyen kumaş → sevkiyat fişi overlay
    await muhasebeFisOverlayAc(fisId);
}

async function muhasebeFisOverlayAc(fisId) {
    _muhasebeFisCekiAktif = fisId;
    if (!(_muhasebeFisCache||[]).length) await muhasebeFisleriYukle();
    let fis = muhasebeFisBul(fisId);
    if (!fis) { if (typeof erpToast === 'function') erpToast('Fiş bulunamadı', 'error'); return; }

    await muhasebeFisHareketleriTazele(fis);
    await muhasebeFisKaliciNoYukle([fis], { bekle: 2000 });
    if (muhasebeFisFiyatAcikMi()) await satisFiyatHazirla();
    fis = muhasebeFisBul(fisId) || fis;
    const esc = muhasebeFisEsc;
    const kalemler = muhasebeFisKalemleriCoz(fis);

    const tarih = fis.created_at ? new Date(fis.created_at).toLocaleDateString('tr-TR') : '';
    const durumYazi = 'Sevkiyat fişi';
    const tipYazi   = muhasebeFisTipEtiket(fis.depo_grup, kalemler);
    const toplamYazi = muhasebeFisKalemToplamYazi(kalemler, fis.depo_grup);
    const teslimMeta = `Teslim alan: ${esc(fis.teslim_alan || '—')} · Plaka: ${esc(fis.plaka || '—')}`;
    const kalemTablo = muhasebeFisKalemTabloHtml(fis.depo_grup, kalemler, {
        toplamYazi,
        darkHead: false
    });

    const html = `<div id="mf-ceki-overlay" style="position:fixed;inset:0;z-index:12000;background:rgba(15,23,42,.6);display:flex;flex-direction:column;align-items:stretch;justify-content:flex-start;padding:0;overflow:hidden;backdrop-filter:blur(2px)">
        <style>@media print{#mf-ceki-overlay{position:static;background:none;padding:0;inset:auto}.mf-ceki-head,.mf-ceki-toolbar{display:none!important}#mf-ceki-overlay>div{box-shadow:none;border-radius:0;width:100%!important}}</style>
        <div class="mf-ceki-box kumas-ceki-box" style="width:min(${fis.depo_grup==='KUMAS'?'1100px':'860px'},100%);background:#fff;border-radius:12px;box-shadow:0 24px 64px rgba(0,0,0,.3);overflow:auto;margin:0 auto;flex:1;min-height:0">
            <div class="kumas-ceki-head mf-ceki-head">
                <div>
                    <h3>SEVKİYAT FİŞİ</h3>
                    <div class="kumas-ceki-meta">${esc(muhasebeFisGorunenNo(fis))} · ${esc(fis.musteri)}${muhasebeFisSfNo(fis) ? ` <span style="font-weight:400;opacity:.6;font-size:.85em">· eski no ${esc(fis.fis_no)}</span>` : ''}</div>
                    <div class="kumas-ceki-musteri">${esc(tarih)} · ${esc(tipYazi)} · ${esc(durumYazi)}</div>
                    <div class="kumas-ceki-musteri">${teslimMeta}</div>
                </div>
                <div class="kumas-ceki-toolbar mf-ceki-toolbar">
                    <button type="button" class="mf-btn mf-btn--print" onclick="event.stopPropagation();muhasebeFisPdfYaz('${esc(fis.id)}')">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M6 9V2h12v7"/><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><rect x="6" y="14" width="12" height="8"/></svg>
                        <span>Yazdır</span>
                    </button>
                    <button type="button" class="mf-btn mf-btn--pdf" onclick="event.stopPropagation();muhasebeFisPdfIndir('${esc(fis.id)}')">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/><path d="M8 13h8M8 17h5"/></svg>
                        <span>PDF indir</span>
                    </button>
                    ${muhasebeFisCiktiFiyatHtml()}
                    <button type="button" class="mf-btn mf-btn--danger-soft" onclick="muhasebeFisCekiKapat()">Kapat</button>
                </div>
            </div>
            <div style="padding:16px;overflow:auto;max-height:none">
                ${kalemler.length ? kalemTablo : '<div style="padding:32px;text-align:center;color:#94a3b8;font-size:13px">Bu fişe ait kalem bulunamadı. Stok hareketi senkronunu bekleyip tekrar deneyin.</div>'}
            </div>
        </div>
    </div>`;

    const old = document.getElementById('mf-ceki-overlay');
    if (old) old.remove();
    document.body.insertAdjacentHTML('beforeend', html);
    document.getElementById('mf-ceki-overlay').addEventListener('click', function(e) {
        if (e.target === this) muhasebeFisCekiKapat();
    });
}

function muhasebeFisCekiKapat() {
    const el = document.getElementById('mf-ceki-overlay');
    if (el) el.remove();
}


/* ─── Satır detay ─── */

function muhasebeFisKalemToplamYazi(kalemler, depoGrup) {
    const ks = kalemler || [];
    const g = String(depoGrup || '').toUpperCase();
    if (g === 'KUMAS' && muhasebeFisSadeMi(ks)) {
        /* Dokuma Depo sevki: her kalem siparişin birimiyle sayılır (adet + metre + kg ayrı ayrı toplanır) */
        const top = { ad: 0, mt: 0, kg: 0 };
        ks.forEach(k => { const m = muhasebeFisDokumaDepoMiktar(k); top.ad += m.ad || 0; top.mt += m.mt || 0; top.kg += m.kg || 0; });
        return muhasebeFisMiktarParcaYazi(top);
    }
    if (g === 'KUMAS') {
        const mt = ks.reduce((s, k) => s + (parseFloat(k.mt) || 0), 0);
        const kg = ks.reduce((s, k) => s + (parseFloat(k.kg) || 0), 0);
        const ad = ks.reduce((s, k) => s + (parseInt(k.adet, 10) || 0), 0);
        return [
            mt > 1e-9 ? mt.toLocaleString('tr-TR', { maximumFractionDigits: 2 }) + ' mt' : '',
            kg > 1e-9 ? kg.toLocaleString('tr-TR', { maximumFractionDigits: 2 }) + ' kg' : '',
            ad > 0 ? ad + ' top' : ''
        ].filter(Boolean).join(' · ') || '—';
    }
    if (g === 'IPLIK') {
        const kg = ks.reduce((s, k) => s + (parseFloat(k.kg) || 0), 0);
        const ad = ks.reduce((s, k) => s + (parseInt(k.adet, 10) || 0), 0);
        return [
            kg > 1e-9 ? kg.toLocaleString('tr-TR', { maximumFractionDigits: 2 }) + ' kg' : '',
            ad > 0 ? ad + ' çuval' : ''
        ].filter(Boolean).join(' · ') || '—';
    }
    const ad = ks.reduce((s, k) => s + (parseInt(k.adet, 10) || 0), 0);
    return ad > 0 ? ad + ' ad' : '—';
}

/** SM-0001 = ham, SM-0001-N = boyalı */
function muhasebeFisKumasKalemHamMi(k) {
    const kod = String(k?.stok_kodu || '').trim();
    if (!kod) return true;
    if (typeof kumasVaryantNoBul === 'function') return kumasVaryantNoBul(kod) === 0;
    return !/^(?:SM|NU)-?\d+-\d+$/i.test(kod);
}

function muhasebeFisKumasListeHamMi(kalemler) {
    const ks = (kalemler || []).filter(Boolean);
    if (!ks.length) return true;
    return ks.every(muhasebeFisKumasKalemHamMi);
}

/** Sevk satırının hangi siparişe ait olduğunu bulur (fişte/irsaliyede gösterilir).
    Kaynaklar sırayla: siparis_sno kolonu → siparis_id ile sipariş kaydı → not
    etiketleri ([SEVK_MERKEZ_ADET:sip=…], [SEVK_GRID:…]) → lot_no (sevkiyatta sno yazılır)
    → SIP-<sno>-K… biçimli yer tutucu stok kodu. */
function muhasebeFisSiparisNo(k) {
    if (!k) return '';
    const dogrudan = String(k.siparis_sno || '').trim();
    if (dogrudan) return dogrudan;

    const sid = (k.siparis_id != null && k.siparis_id !== '') ? String(k.siparis_id) : '';
    const sipBul = (id) => {
        if (!id || typeof dataCache === 'undefined') return '';
        const s = (dataCache.siparisler || []).find(x => String(x.id) === String(id));
        return s ? String(s.sno || '').trim() : '';
    };
    if (sid) { const s = sipBul(sid); if (s) return s; }

    const not = String(k.notlar || '');
    let m = not.match(/\[SEVK_MERKEZ_ADET:sip=([^\]|]+)\|/i) || not.match(/\[SEVK_GRID:([^\]|]+)\|/i);
    if (m) { const s = sipBul(m[1]); if (s) return s; }
    m = not.match(/Sipariş\s+(SP\s*\d+)/i);
    if (m) return m[1].replace(/\s+/g, '');

    m = String(k.stok_kodu || '').match(/^SIP-([^-]+)-K\d+/i);
    if (m) return m[1];

    const lot = String(k.lot_no || '').trim();
    if (/^SP\s*\d+$/i.test(lot)) return lot.replace(/\s+/g, '');
    return '';
}

function muhasebeFisKalemBasliklar(depoGrup, opts) {
    opts = opts || {};
    if (String(depoGrup || '').toUpperCase() === 'KUMAS') {
        if (opts.kumasHam) {
            return ['#', 'Stok kodu', 'Ürün', 'Kumaş cinsi', 'Terbiye', 'Tarak eni', 'Atkı sıklığı', 'Çözgü sıklığı', 'Atkı ipi', 'Çözgü ipi', 'Miktar'];
        }
        return ['#', 'Sipariş', 'Stok kodu', 'Ürün', 'Kumaş cinsi', 'Renk', 'Terbiye', 'Miktar'];
    }
    return ['#', 'Sipariş', 'Stok kodu', 'Ürün', 'Ürün grubu', 'Renk', 'Ebat', 'Miktar'];
}

function muhasebeFisKalemHucreler(k, i, depoGrup, opts) {
    opts = opts || {};
    const esc = muhasebeFisEsc;
    if (String(depoGrup || '').toUpperCase() === 'KUMAS') {
        if (opts.kumasHam) {
            return [
                String(i + 1),
                k.stok_kodu || '—',
                k.urun_adi || '—',
                k.kumas_cinsi || '—',
                k.terbiye || '—',
                k.tarak_eni || '—',
                k.atki_sikligi || '—',
                k.cozgu_sikligi || '—',
                k.atki_ipi || '—',
                k.cozgu_ipi || '—',
                muhasebeFisKalemMiktarYazi(k)
            ].map(esc);
        }
        return [
            String(i + 1),
            k.siparis_no || muhasebeFisSiparisNo(k) || '—',
            k.stok_kodu || '—',
            k.urun_adi || '—',
            k.kumas_cinsi || '—',
            k.renk || '—',
            k.terbiye || '—',
            muhasebeFisKalemMiktarYazi(k)
        ].map(esc);
    }
    return [
        String(i + 1),
        k.siparis_no || muhasebeFisSiparisNo(k) || '—',
        k.stok_kodu || '—',
        k.urun_adi || '—',
        k.urun_grubu || '—',
        k.renk || '—',
        k.ebat || '—',
        muhasebeFisFisMiktarYazi(k)
    ].map(esc);
}

function muhasebeFisKalemTabloHtml(depoGrupHam, kalemler, opts) {
    opts = opts || {};
    const esc = muhasebeFisEsc;
    const ks = (kalemler || []).filter(muhasebeFisKalemGosterilebilirMi);
    /* Dokuma Depo sevki mamül düzeninde çizilir (toplam satırı fişin kendi grubuyla hesaplanır) */
    const depoGrup = muhasebeFisDuzenGrup(depoGrupHam, ks);
    const kumasHam = String(depoGrup || '').toUpperCase() === 'KUMAS' && muhasebeFisKumasListeHamMi(ks);
    const heads = muhasebeFisKalemBasliklar(depoGrup, { kumasHam });
    const last = heads.length - 1;
    const fiyatli = muhasebeFisFiyatAcikMi();
    const fiyatlar = fiyatli ? ks.map(k => satisFiyatFisKalem(k)) : [];
    const th = 'padding:6px 10px;text-align:left;font-size:10px;font-weight:600;color:var(--text3);border-bottom:1px solid var(--border)';
    const td = 'padding:6px 10px;font-size:12px;border-bottom:1px solid var(--border)';
    const headHtml = heads.map((h, i) =>
        `<th style="${th}${i === last ? ';text-align:right' : ''}${i === 0 ? ';width:28px' : ''}">${esc(h)}</th>`
    ).join('') + (fiyatli ? `<th style="${th};text-align:right">Birim fiyat</th><th style="${th};text-align:right">Tutar</th>` : '');
    const bodyHtml = ks.map((k, i) => {
        const cells = muhasebeFisKalemHucreler(k, i, depoGrup, { kumasHam });
        return `<tr>${cells.map((c, j) =>
            `<td data-th="${esc(heads[j] || '')}" style="${td}${j === 1 ? ';font-weight:600;font-family:DM Mono,monospace;font-size:11px' : ''}${j === last ? ';text-align:right;font-weight:600' : ''}">${c}</td>`
        ).join('')}${fiyatli ? (() => {
            const f = satisFiyatFisHucre(fiyatlar[i]);
            return `<td data-th="Birim fiyat" style="${td};text-align:right;white-space:nowrap;font-family:DM Mono,monospace;font-size:11px">${esc(f.fiyat)}</td><td data-th="Tutar" style="${td};text-align:right;white-space:nowrap;font-weight:600">${esc(f.tutar)}</td>`;
        })() : ''}</tr>`;
    }).join('');
    const toplam = opts.toplamYazi || muhasebeFisKalemToplamYazi(ks, depoGrupHam);
    return `<div class="mf-kalem-wrap"><table class="mf-kalem-tablo" style="width:100%;border-collapse:collapse">
        <thead><tr style="background:var(--surface)">${headHtml}</tr></thead>
        <tbody>${bodyHtml || `<tr><td colspan="${heads.length + (fiyatli ? 2 : 0)}" style="padding:12px;text-align:center;color:var(--text3)">Kalem yok</td></tr>`}
            ${ks.length ? `<tr style="background:var(--surface);font-weight:700">
                <td colspan="${last}" style="padding:8px 10px;font-size:11px;text-align:right;border-top:2px solid var(--border)">TOPLAM</td>
                <td style="padding:8px 10px;font-size:12px;text-align:right;border-top:2px solid var(--border)">${esc(toplam)}</td>
                ${fiyatli ? `<td style="border-top:2px solid var(--border)"></td><td style="padding:8px 10px;font-size:12px;text-align:right;white-space:nowrap;border-top:2px solid var(--border)">${esc(satisFiyatFisToplamYazi(fiyatlar))}</td>` : ''}
            </tr>` : ''}
        </tbody>
    </table></div>`;
}

function muhasebeFisSatirDetay(fis) {
    const ks = muhasebeFisKalemleriCoz(fis);
    const esc = muhasebeFisEsc;
    const id = esc(fis.id);
    const icoEye = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8S1 12 1 12z"/><circle cx="12" cy="12" r="3"/></svg>';
    const icoPrint = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M6 9V2h12v7"/><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><rect x="6" y="14" width="12" height="8"/></svg>';
    const icoPdf = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/><path d="M8 13h8M8 17h5"/></svg>';
    const icoCeki = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M9 5H7a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2"/><rect x="9" y="3" width="6" height="4" rx="1"/><path d="M9 12h6M9 16h4"/></svg>';
    /* Dokuma Depo sevkinde çeki (top top metre) listesi yok — kalem adetle / metreyle tek satır */
    const cekiBtn = (fis.depo_grup === 'KUMAS' && (fis.hareket_ids || []).length && !muhasebeFisSadeMi(ks))
        ? `<button type="button" class="mf-btn mf-btn--ceki" onclick="event.stopPropagation();muhasebeFisCekiGoster('${id}')">${icoCeki}<span>Çeki listesi</span></button>`
        : '';
    const meta = [
        fis.teslim_alan ? `Teslim: ${esc(fis.teslim_alan)}` : '',
        fis.plaka ? `Plaka: ${esc(fis.plaka)}` : '',
        fis.sofor ? `Şoför: ${esc(fis.sofor)}` : '',
        fis.teslim_tel ? `Tel: ${esc(fis.teslim_tel)}` : ''
    ].filter(Boolean).join(' · ');
    return `<div class="mf-fis-detay-panel">
        <div class="mf-fis-detay-acts" onclick="event.stopPropagation()">
            <button type="button" class="mf-btn mf-btn--view" onclick="muhasebeFisOverlayAc('${id}')">${icoEye}<span>Fiş görüntüle</span></button>
            <button type="button" class="mf-btn mf-btn--print" onclick="muhasebeFisPdfYaz('${id}')">${icoPrint}<span>Yazdır</span></button>
            <button type="button" class="mf-btn mf-btn--pdf" onclick="muhasebeFisPdfIndir('${id}')">${icoPdf}<span>PDF indir</span></button>
            ${cekiBtn}
            ${muhasebeFisCiktiFiyatHtml()}
            ${(typeof fisDuzeltYetkiliMi === 'function' && fisDuzeltYetkiliMi()) ? `<button type="button" class="mf-btn" style="border-color:var(--rose-c,#f43f5e);color:var(--rose-c,#f43f5e)" title="Yalnız admin: başlık, miktar, kalemi / fişi geri alma — depo, sipariş sevk sayısı ve günlük birlikte düzelir" onclick="event.stopPropagation();fisDuzeltAc('${id}')"><span>✎ Fişi düzenle</span></button>` : ''}
        </div>
        ${meta ? `<div class="mf-fis-detay-meta">${meta}</div>` : ''}
        ${muhasebeFisKalemTabloHtml(fis.depo_grup, ks)}
        ${fis.notlar ? `<div class="mf-fis-detay-not">Not: ${esc(fis.notlar)}</div>` : ''}
    </div>`;
}

/* ─── Render ─── */

let _muhasebeFisRenderSeq = 0;

function muhasebeFisListeImza(ham) {
    const f = _muhasebeFisFiltre || {};
    const acik = Object.keys(_muhasebeFisAcik || {}).filter(k => _muhasebeFisAcik[k]).sort().join(',');
    const rows = (ham || []).slice(0, _muhasebeFisListeLimit).map(x => [
        x.id, x.durum, x.irsaliye_no || '', x.musteri || '',
        (x.hareket_ids || []).length, (x.kalemler || []).length
    ].join(':'));
    return [
        f.q || '', f.tip || '', f.bas || '', f.bit || '',
        'sf' + _muhasebeFisSfSurum,                 /* kalıcı numaralar gelince liste yeniden çizilsin */
        _muhasebeFisGecmisAcik ? '1' : '0',
        String(_muhasebeFisListeLimit || muhasebeFisSayfaAdim()),
        (ham || []).length,
        _muhasebeFisStokKaynak?.tamMi ? '1' : '0',
        acik,
        (typeof satisFiyatImza === 'function' ? satisFiyatImza() : ''),
        rows.join('|')
    ].join('~');
}

async function renderMuhasebeFisListe(opts) {
    opts = opts || {};
    const list = document.getElementById('main-list');
    if (!list) return;
    if (typeof appMode === 'string' && appMode && appMode !== 'MUHASEBE_FIS') return;
    muhasebeFisFiltreIlkYukle();
    /* Fiyat yetkilisinde fiyatlar ilk çizimden önce okunur (yetkisizde istek yok) */
    if (muhasebeFisFiyatAcikMi()) {
        try { await satisFiyatHazirla(); } catch (e) {}
        if (typeof appMode === 'string' && appMode && appMode !== 'MUHASEBE_FIS') return;
    }

    const quiet = opts.quiet === true;
    const force = opts.force === true;
    if (opts.resetLimit !== false && force) muhasebeFisListeLimitSifirla();

    const stale = !_muhasebeFisCacheAt || (Date.now() - _muhasebeFisCacheAt) > MUHASEBE_FIS_CACHE_MS;
    const cacheHazir = Array.isArray(_muhasebeFisCache) && _muhasebeFisCache.length > 0;

    if (cacheHazir && !force && !stale) {
        muhasebeFisListeGovdeYaz(list, _muhasebeFisCache);
        return;
    }

    if (cacheHazir) {
        muhasebeFisListeGovdeYaz(list, _muhasebeFisCache);
    } else if (!quiet) {
        list.innerHTML = '<div style="padding:24px;text-align:center;color:var(--text3);font-size:11px">Sevkiyat fişleri yükleniyor…</div>';
    }

    if (quiet && !force) return;

    const seq = ++_muhasebeFisRenderSeq;
    const ham = await muhasebeFisleriYukle({ force: force && !cacheHazir });
    if (seq !== _muhasebeFisRenderSeq) return;
    if (typeof appMode === 'string' && appMode && appMode !== 'MUHASEBE_FIS') return;
    muhasebeFisListeGovdeYaz(list, ham);
}

function muhasebeFisListeGovdeYaz(list, ham, renderOpts) {
    renderOpts = renderOpts || {};
    if (!list) return;
    const filt = _muhasebeFisFiltre || { q:'', tip:'HEPSİ', bas:'', bit:'' };
    const filtered = muhasebeFisFiltreUygula(ham, filt);
    const limit = Math.max(muhasebeFisSayfaAdim(), parseInt(_muhasebeFisListeLimit, 10) || muhasebeFisSayfaAdim());
    const visible = filtered.slice(0, limit);
    const toplam = (ham || []).length;
    const esc = muhasebeFisEsc;
    const dahaFazlaVar = limit < filtered.length || !_muhasebeFisStokKaynak?.tamMi;

    const yeni = !window.ERP_MOBIL_LITE;
    /* Masaüstü (04.11.2026 görsel yenileme): tip seçici sekmelere, süzgeç tek satır (alan kimlikleri aynı — mf-filtre-tip gizli kalır) */
    const tipSay = { 'HEPSİ': 0, MAMUL: 0, KUMAS: 0, IPLIK: 0, DOKUMA: 0 };
    if (yeni) {
        muhasebeFisFiltreUygula(ham, { ...filt, tip: 'HEPSİ' }).forEach(fx => {
            tipSay['HEPSİ']++;
            const dokuma = String(fx.depo_grup || '').toUpperCase() === 'KUMAS' && muhasebeFisSadeMi(fx.kalemler);
            const g = dokuma ? 'DOKUMA' : String(fx.depo_grup || '').toUpperCase();
            if (Object.prototype.hasOwnProperty.call(tipSay, g)) tipSay[g]++;
        });
    }
    const tipSekme = (kod, ad) => `<button type="button" class="sip-sekme${String(filt.tip || 'HEPSİ').toUpperCase() === kod ? ' on' : ''}" onclick="muhasebeFisTipSec('${kod}')">${ad}<b>${(tipSay[kod] || 0).toLocaleString('tr-TR')}</b></button>`;
    const sekmeHtml = yeni ? `<div class="mf2-sekmeler">${tipSekme('HEPSİ', 'Tümü')}${tipSekme('MAMUL', 'Mamül')}${tipSekme('KUMAS', 'Kumaş')}${tipSekme('IPLIK', 'İplik')}${tipSekme('DOKUMA', 'Dokuma depo')}</div>` : '';
    const filtHtml0 = typeof stokListeFiltreBarHtml === 'function' ? stokListeFiltreBarHtml({
        prefix: 'mf-filtre',
        filtre: { q: filt.q || '', tip: filt.tip || 'HEPSİ', bas: filt.bas || '', bit: filt.bit || '' },
        araPlaceholder: 'Fiş no, müşteri, teslim alan, plaka, ürün…',
        tipLabel: 'Tip',
        tipOptions: [
            { value: 'HEPSİ', label: 'Tümü' },
            { value: 'MAMUL', label: 'Mamül' },
            { value: 'KUMAS', label: 'Kumaş' },
            { value: 'IPLIK', label: 'İplik' },
            { value: 'DOKUMA', label: 'Dokuma depo' }
        ],
        onChangeFn: 'muhasebeFisFiltreYenile',
        onResetFn: 'muhasebeFisFiltreleriSifirla',
        debounceKey: 'mf-filtre-ara',
        kompakt: yeni
    }) : '';
    const filtHtml = yeni ? `<div class="mf2-bar">${sekmeHtml}${filtHtml0}</div>` : filtHtml0;

    const ozetHtml = yeni ? `<div class="mf2-ozet"><b>${filtered.length.toLocaleString('tr-TR')}</b> fiş${filtered.length !== toplam ? ` <span>· yüklü ${toplam.toLocaleString('tr-TR')}</span>` : ''}${visible.length < filtered.length ? ` <span>· ${visible.length.toLocaleString('tr-TR')} gösteriliyor</span>` : ''}</div>` : `<div class="mf-ozet">
        <span class="mf-ozet-chip"><em>Yüklü fiş</em><b>${toplam}</b></span>
        <span class="mf-ozet-chip"><em>Filtre</em><b>${filtered.length}</b></span>
        <span class="mf-ozet-chip"><em>Gösterilen</em><b>${visible.length}</b></span>
    </div>`;

    const rowHtml = (fis) => {
        const id = esc(fis.id);
        const acik = muhasebeFisSatirAcikMi(fis.id);
        const kalemler = muhasebeFisKalemleriCoz(fis);
        const adetTop  = kalemler.reduce((s,k) => s+(parseInt(k.adet,10)||0), 0);
        const mtTop    = kalemler.reduce((s,k) => s+(parseFloat(k.mt)||0), 0);
        const sade = fis.depo_grup === 'KUMAS' && muhasebeFisSadeMi(kalemler);
        const miktarYazi = sade
            ? muhasebeFisKalemToplamYazi(kalemler, 'KUMAS')
            : fis.depo_grup === 'KUMAS'
            ? (mtTop.toLocaleString('tr-TR',{maximumFractionDigits:2}) + ' mt')
            : (fis.depo_grup === 'IPLIK'
                ? muhasebeFisKalemToplamYazi(kalemler, 'IPLIK')
                : (adetTop + ' ad'));
        const k0 = kalemler[0];
        const kalemOzet = k0
            ? (fis.depo_grup === 'KUMAS'
                ? [k0.stok_kodu, k0.urun_adi || k0.kumas_cinsi, k0.renk].filter(Boolean).join(' · ')
                : (fis.depo_grup === 'IPLIK'
                    ? [k0.stok_kodu, k0.urun_adi].filter(Boolean).join(' · ')
                    : [k0.stok_kodu, k0.urun_adi, k0.renk].filter(Boolean).join(' · ')))
            : '';
        const ozetEk = kalemler.length > 1 ? ` · +${kalemler.length - 1}` : '';
        const tarih = fis.created_at
            ? new Date(fis.created_at).toLocaleString('tr-TR',{day:'2-digit',month:'2-digit',year:'numeric',hour:'2-digit',minute:'2-digit'})
            : '—';
        const tip = muhasebeFisTipEtiket(fis.depo_grup, kalemler);
        const tipCls = yeni ? (fis.depo_grup === 'IPLIK' ? ' mf2-tip--iplik' : (tip === 'Dokuma depo' ? ' mf2-tip--dokuma' : (fis.depo_grup === 'KUMAS' ? ' mf2-tip--kumas' : ' mf2-tip--mamul'))) : '';
        const chevHtml = yeni
            ? (document.getElementById('sbi-asagi') ? '<svg class="svk2-ikon" aria-hidden="true"><use href="#sbi-asagi"/></svg>' : (acik ? '▾' : '▸'))
            : (acik ? '▾' : '▸');
        return `<tr class="mf-fis-tr${acik ? ' is-open' : ''}" id="mf-row-${id}" onclick="muhasebeFisSatirToggle('${id}')" title="Detayı aç/kapat">
            <td class="mf-fis-chev-td"><span class="mf-fis-chev" id="mf-chev-${id}">${chevHtml}</span></td>
            <td class="mf-fis-kod">${muhasebeFisSfNo(fis)
                ? `<div style="font-weight:700;letter-spacing:.2px">${esc(muhasebeFisSfNo(fis))}</div><div style="font-size:11px;opacity:.55;margin-top:1px">${esc(fis.fis_no || '')}</div>`
                : esc(fis.fis_no || '—')}</td>
            <td class="mf-fis-tarih">${esc(tarih)}</td>
            <td class="mf-fis-tip">${yeni ? `<span class="mf2-tip${tipCls}">${esc(tip)}</span>` : esc(tip)}</td>
            <td class="mf-fis-musteri">${esc(fis.musteri || '—')}</td>
            <td class="num mf-fis-miktar">${esc(miktarYazi)}</td>
            ${yeni ? '' : `<td class="mf-fis-ozet">${esc(kalemOzet)}${ozetEk ? esc(ozetEk) : ''}</td>`}
        </tr>
        <tr class="mf-fis-detail${acik ? ' is-open' : ''}" id="mf-detay-${id}" style="display:${acik ? '' : 'none'}">
            <td colspan="${yeni ? 6 : 7}">${acik ? muhasebeFisSatirDetay(fis) : ''}</td>
        </tr>`;
    };

    const listeHtml = visible.length
        ? `<div class="ms-table-wrap mf-table-wrap"><table class="ms-table mf-table">
            <thead><tr>
                <th style="width:28px"></th>
                <th>Fiş no</th>
                <th>Tarih</th>
                <th>Tip</th>
                <th>Müşteri</th>
                <th class="num">Miktar</th>
                ${yeni ? '' : '<th>Özet</th>'}
            </tr></thead>
            <tbody>${muhasebeFisKartHafizayla(() => visible.map(rowHtml).join(''))}</tbody>
        </table></div>`
        : (filtered.length
            ? '<div class="mf-empty">Gösterilecek fiş yok — daha fazla yüklemeyi deneyin.</div>'
            : '<div class="mf-empty">Sevkiyat fişi yok.</div>');

    const dahaFazlaHtml = (visible.length && dahaFazlaVar)
        ? `<div class="mf-daha-fazla-wrap" id="mf-daha-fazla-wrap">
            <button type="button" id="mf-daha-fazla-btn" class="mf-daha-fazla-btn" onclick="muhasebeFisDahaFazlaGoster()">
                ${muhasebeFisSayfaAdim()} fiş daha göster${limit < filtered.length ? ` (${filtered.length - limit} filtrede kaldı)` : ''}
            </button>
           </div>`
        : '';

    const html = `<div data-mf-root="1" class="mf-ekran${yeni ? ' mf2' : ''}">
        ${yeni ? '' : '<div class="mf-ekran-baslik">Sevkiyat fişleri</div>'}
        ${filtHtml}${ozetHtml}
        ${listeHtml}${dahaFazlaHtml}
    </div>`;

    const sig = muhasebeFisListeImza(ham);
    const bizimListe = !!list.querySelector('[data-mf-root], .mf-fis-row, .mf-fis-tr, .mf-fis-section');
    if (bizimListe && list.dataset.mfSig === sig) return;
    const aktif = document.activeElement;
    const keepId = (aktif && String(aktif.id || '').startsWith('mf-filtre-')) ? aktif.id : '';
    const keepVal = keepId ? aktif.value : '';
    const keepSel = keepId && typeof aktif.selectionStart === 'number'
        ? [aktif.selectionStart, aktif.selectionEnd]
        : null;
    const sc = document.querySelector('.content-scroll');
    const top = sc ? sc.scrollTop : 0;
    list.innerHTML = html;
    list.dataset.mfSig = sig;
    if (renderOpts.scrollAnchor) {
        requestAnimationFrame(() => {
            const anchor = document.getElementById(renderOpts.scrollAnchor);
            if (anchor) anchor.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        });
    } else if (sc) sc.scrollTop = top;
    if (keepId) {
        const el = document.getElementById(keepId);
        if (el) {
            try {
                el.focus();
                if (keepVal != null) el.value = keepVal;
                if (keepSel && el.setSelectionRange) el.setSelectionRange(keepSel[0], keepSel[1]);
            } catch (e) {}
        }
    }
}

/* ─── PDF yazdır ─── */

function muhasebeFisYazdirBasliklar(depoGrup, opts) {
    opts = opts || {};
    const g = String(depoGrup || '').toUpperCase();
    if (g === 'KUMAS') {
        if (opts.kumasHam) {
            return ['Stok kodu', 'Ürün', 'Kumaş cinsi', 'Terbiye', 'Tarak eni', 'Ham en', 'Miktar'];
        }
        return ['Sipariş', 'Stok kodu', 'Ürün', 'Kumaş cinsi', 'Renk', 'Terbiye', 'Miktar'];
    }
    if (g === 'IPLIK') {
        return ['Stok kodu', 'Ürün', 'Marka', 'Renk', 'Miktar'];
    }
    return ['Sipariş', 'Stok kodu', 'Ürün', 'Ürün grubu', 'Renk', 'Ebat', 'Miktar'];
}

function muhasebeFisYazdirHucreler(k, depoGrup, opts) {
    opts = opts || {};
    const esc = muhasebeFisEsc;
    const g = String(depoGrup || '').toUpperCase();
    if (g === 'KUMAS') {
        if (opts.kumasHam) {
            return [
                k.stok_kodu || '—',
                k.urun_adi || '—',
                k.kumas_cinsi || '—',
                k.terbiye || '—',
                k.tarak_eni || '—',
                k.ham_en || '—',
                muhasebeFisKalemMiktarYazi(k)
            ].map(esc);
        }
        return [
            k.siparis_no || muhasebeFisSiparisNo(k) || '—',
            k.stok_kodu || '—',
            k.urun_adi || '—',
            k.kumas_cinsi || '—',
            k.renk || '—',
            k.terbiye || '—',
            muhasebeFisKalemMiktarYazi(k)
        ].map(esc);
    }
    if (g === 'IPLIK') {
        return [
            k.stok_kodu || '—',
            k.urun_adi || '—',
            k.urun_grubu || '—',
            k.renk || '—',
            muhasebeFisKalemMiktarYazi(k)
        ].map(esc);
    }
    /* Mamül (ve mamül düzeninde çizilen Dokuma Depo sevki). Başlıkta "Sipariş" var: hücresi 10.09'dan beri eksikti,
       yazdırılan mamül fişinde sütunlar bir sola kayıyor, "Miktar" boş kalıyordu (14.10.2026). */
    return [
        k.siparis_no || muhasebeFisSiparisNo(k) || '—',
        k.stok_kodu || '—',
        k.urun_adi || '—',
        k.urun_grubu || '—',
        k.renk || '—',
        k.ebat || '—',
        muhasebeFisFisMiktarYazi(k)
    ].map(esc);
}

async function muhasebeFisPdfYaz(id) {
    if (!(_muhasebeFisCache||[]).length) await muhasebeFisleriYukle();
    let fis = muhasebeFisBul(id);
    if (fis) await muhasebeFisHareketleriTazele(fis);
    if (fis) await muhasebeFisKaliciNoYukle([fis], { bekle: 2000 });
    const fiyatli = _muhasebeFisCiktiFiyatli && muhasebeFisFiyatAcikMi();
    if (fiyatli) await satisFiyatHazirla();
    const html = muhasebeFisBelgeHtml(id, { fiyatli });
    if (!html) return;
    fis = muhasebeFisBul(id) || fis;
    if (typeof erpBelgeYazdir === 'function') erpBelgeYazdir(html, muhasebeFisGorunenNo(fis) || 'Fiş');
    else if (typeof erpPrintHtml === 'function') erpPrintHtml(html, { title: muhasebeFisGorunenNo(fis) || 'Fiş' });
    else {
        const win = window.open('', '_blank');
        if (win) { win.document.write(html); win.document.close(); }
        else if (typeof erpToast === 'function') erpToast('Popup engellendi — tarayıcıda popup iznini açın', 'warn');
    }
}

async function muhasebeFisPdfIndir(id) {
    if (!(_muhasebeFisCache||[]).length) await muhasebeFisleriYukle();
    let fis = muhasebeFisBul(id);
    if (fis) await muhasebeFisHareketleriTazele(fis);
    if (fis) await muhasebeFisKaliciNoYukle([fis], { bekle: 2000 });
    const fiyatli = _muhasebeFisCiktiFiyatli && muhasebeFisFiyatAcikMi();
    if (fiyatli) await satisFiyatHazirla();
    const html = muhasebeFisBelgeHtml(id, { fiyatli });
    if (!html) return;
    fis = muhasebeFisBul(id) || fis;
    const ad = (muhasebeFisGorunenNo(fis)
        ? ('sevkiyat-fis-' + muhasebeFisGorunenNo(fis))
        : ('sevkiyat-fis-' + (id || 'belge'))) + (fiyatli ? '-fiyatli' : '');
    if (typeof erpBelgePdfIndir === 'function') {
        await erpBelgePdfIndir(html, ad);
        return;
    }
    await muhasebeFisPdfYaz(id);
}

function muhasebeFisBelgeHtml(id, opts) {
    const fis = muhasebeFisBul(id);
    if (!fis) { if (typeof erpToast === 'function') erpToast('Fiş bulunamadı', 'error'); return ''; }
    const esc = muhasebeFisEsc;
    const kalemler = muhasebeFisKalemleriCoz(fis);
    /* Dokuma Depo sevki mamül düzeninde yazdırılır */
    const duzen = muhasebeFisDuzenGrup(fis.depo_grup, kalemler);
    const kumasHam = duzen === 'KUMAS' && muhasebeFisKumasListeHamMi(kalemler);

    const heads = muhasebeFisYazdirBasliklar(duzen, { kumasHam });
    const last = heads.length - 1;
    /* Satış fiyatı yalnız istenirse (opts.fiyatli = "Çıktıda fiyat") ve oturum fiyat yetkiliyse */
    const fiyatli = !!(opts && opts.fiyatli) && muhasebeFisFiyatAcikMi();
    const fiyatlar = fiyatli ? kalemler.map(k => satisFiyatFisKalem(k)) : [];
    const kalemRows = kalemler.map((k, i) => {
        const cells = muhasebeFisYazdirHucreler(k, duzen, { kumasHam });
        const f = fiyatli ? satisFiyatFisHucre(fiyatlar[i]) : null;
        return `<tr>${cells.map((c, j) => `<td${j===last?' class="r"':''}${j===0?' class="kod"':''}>${c}</td>`).join('')}${f ? `<td class="r">${esc(f.fiyat)}</td><td class="r">${esc(f.tutar)}</td>` : ''}</tr>`;
    }).join('');
    const topYazi = muhasebeFisKalemToplamYazi(kalemler, fis.depo_grup);
    const tarih = fis.created_at
        ? new Date(fis.created_at).toLocaleString('tr-TR', { day:'2-digit', month:'2-digit', year:'numeric', hour:'2-digit', minute:'2-digit' })
        : new Date().toLocaleString('tr-TR');
    const depoAd = duzen !== String(fis.depo_grup || '').toUpperCase()
        ? muhasebeFisTipEtiket(fis.depo_grup, kalemler)
        : muhasebeFisDepoGrupEtiket(fis.depo_grup) + ' depo';
    const metaSatir = [
        fis.musteri ? `<div class="meta-row"><span>Müşteri</span><b>${esc(fis.musteri)}</b></div>` : '',
        `<div class="meta-row"><span>Teslim alan</span><b>${esc(fis.teslim_alan || '—')}</b></div>`,
        fis.teslim_tel ? `<div class="meta-row"><span>Telefon</span><b>${esc(fis.teslim_tel)}</b></div>` : '',
        `<div class="meta-row"><span>Plaka</span><b>${esc(fis.plaka || '—')}</b></div>`,
        fis.sofor ? `<div class="meta-row"><span>Şoför</span><b>${esc(fis.sofor)}</b></div>` : '',
        fis.teslim_adres ? `<div class="meta-row meta-row--full"><span>Teslim adresi</span><b>${esc(fis.teslim_adres)}</b></div>` : '',
        fis.notlar ? `<div class="meta-row meta-row--full"><span>Not</span><b>${esc(fis.notlar)}</b></div>` : ''
    ].filter(Boolean).join('');

    // PDF için px ölçü (mm + html2canvas kaydırma/boş sayfa üretebiliyor)
    const html = `<!DOCTYPE html><html lang="tr"><head><meta charset="UTF-8"><title>${esc(muhasebeFisGorunenNo(fis) || 'Sevkiyat Fişi')}</title>
    <style>*{box-sizing:border-box;margin:0;padding:0}body{font-family:'Segoe UI',Arial,sans-serif;background:#fff;color:#111;font-size:12px}
    .page{width:794px;max-width:794px;margin:0;padding:36px 40px;background:#fff;color:#111}
    .antet{display:flex;justify-content:space-between;align-items:flex-start;gap:16px;border-bottom:2px solid #111;padding-bottom:10px;margin-bottom:10px}
    .antet-sol{display:flex;gap:12px;align-items:flex-start;min-width:0}
    .unvan{font-size:15px;font-weight:800;letter-spacing:-0.2px;line-height:1.2;text-transform:uppercase}
    .kimlik{margin-top:4px;font-size:10px;color:#333;line-height:1.45}
    .antet-sag{text-align:right;flex-shrink:0}
    .belge{font-size:13px;font-weight:800;letter-spacing:.08em;text-transform:uppercase}
    .belge-no{margin-top:4px;font-size:12px;font-family:'Courier New',monospace;font-weight:700}
    .belge-meta{margin-top:3px;font-size:10px;color:#444}
    .meta{display:grid;grid-template-columns:1fr 1fr;gap:4px 18px;margin-bottom:12px;font-size:11px}
    .meta-row{display:flex;gap:8px;align-items:baseline}
    .meta-row span{color:#666;min-width:88px;font-size:9px;text-transform:uppercase;letter-spacing:.04em}
    .meta-row--full{grid-column:1/-1}
    table{width:100%;border-collapse:collapse}
    thead th{padding:7px 8px;font-size:9px;font-weight:700;text-align:left;border-bottom:2px solid #111;white-space:nowrap}
    thead th.r{text-align:right}
    tbody td{padding:6px 8px;font-size:11px;border-bottom:1px solid #ddd;vertical-align:top}
    tbody td.r{text-align:right;font-family:'Courier New',monospace;font-weight:600;white-space:nowrap}
    tbody td.kod{font-family:'Courier New',monospace;font-size:10px;white-space:nowrap}
    tfoot td{padding:8px 10px;font-size:12px;font-weight:700;border-top:2px solid #111}
    tfoot td.r{text-align:right;font-family:'Courier New',monospace}
    .imza{margin-top:22px;display:flex;justify-content:space-between;gap:16px}
    .imza div{width:32%;text-align:center}
    .imza i{display:block;border-top:1px solid #999;margin:28px auto 6px;width:85%;font-style:normal}
    .imza span{font-size:9px;color:#555;text-transform:uppercase;letter-spacing:.06em}
    .dip{margin-top:14px;font-size:8px;color:#777;text-align:center}
    @page{size:A4;margin:8mm}
    @media print{.no-print{display:none!important}}
    </style></head><body>
    <div class="page">
        <div class="antet">
            <div class="antet-sol">
                <div>
                    <div class="unvan">Simteks Tekstil San. ve Tic. Ltd. Şti.</div>
                    <div class="kimlik">
                        Hacıeyüplü Mah. 3211 Sk. No:2 Merkezefendi / Denizli<br>
                        Tel: 0258 371 67 96 · info@simtekstekstil.com.tr<br>
                        Gökpınar V.D. · VKN 7700062956 · www.simtekstekstil.com.tr
                    </div>
                </div>
            </div>
            <div class="antet-sag">
                <div class="belge">Sevkiyat Fişi</div>
                <div class="belge-no">${esc(muhasebeFisGorunenNo(fis) || '—')}</div>
                <div class="belge-meta">${esc(tarih)}<br>${esc(depoAd)}</div>
            </div>
        </div>
        ${metaSatir ? `<div class="meta">${metaSatir}</div>` : ''}
        <table>
            <thead><tr>${heads.map((h,i) => `<th${i===last?' class="r"':''}>${esc(h)}</th>`).join('')}${fiyatli ? '<th class="r">Birim fiyat</th><th class="r">Tutar</th>' : ''}</tr></thead>
            <tbody>${kalemRows||`<tr><td colspan="${heads.length + (fiyatli ? 2 : 0)}" style="padding:16px;text-align:center;color:#888">Kalem bulunamadı</td></tr>`}</tbody>
            <tfoot><tr><td colspan="${last}">TOPLAM</td><td class="r">${esc(topYazi||'—')}</td>${fiyatli ? `<td></td><td class="r">${esc(satisFiyatFisToplamYazi(fiyatlar))}</td>` : ''}</tr></tfoot>
        </table>
        <div class="imza">
            <div><i></i><span>Teslim Eden</span></div>
            <div><i>${esc(fis.teslim_alan || '')}</i><span>Teslim Alan</span></div>
            <div><i>${esc(fis.plaka || '')}</i><span>Plaka / Onay</span></div>
        </div>
        <div class="dip">Bu belge Simteks Tekstil San. ve Tic. Ltd. Şti. sevkiyat fişidir.</div>
    </div>
    </body></html>`;
    return html;
}

/* ─── Window exports ─── */
window.muhasebeFisFiltreOku          = muhasebeFisFiltreOku;
window.muhasebeFisFiltreIlkYukle     = muhasebeFisFiltreIlkYukle;
window.muhasebeFisMamulCikisKaydet   = muhasebeFisMamulCikisKaydet;
window.muhasebeFisKumasCikisKaydet   = muhasebeFisKumasCikisKaydet;
window.muhasebeFisIplikCikisKaydet   = muhasebeFisIplikCikisKaydet;
window.muhasebeFisCikisSonrasiBul    = muhasebeFisCikisSonrasiBul;
window.muhasebeFisDepoGrupEtiket     = muhasebeFisDepoGrupEtiket;
window.muhasebeFisIrsaliyeIsaretle   = muhasebeFisIrsaliyeIsaretle;
window.muhasebeFisBeklemeyeAl        = muhasebeFisBeklemeyeAl;
window.muhasebeFisSatirToggle        = muhasebeFisSatirToggle;
window.muhasebeFisGecmisToggle       = muhasebeFisGecmisToggle;
window.muhasebeFisFiltreYenile       = muhasebeFisFiltreYenile;
window.muhasebeFisFiltreleriSifirla  = muhasebeFisFiltreleriSifirla;
window.muhasebeFisDahaFazlaGoster     = muhasebeFisDahaFazlaGoster;
window.muhasebeFisListeLimitSifirla   = muhasebeFisListeLimitSifirla;
window.muhasebeFisCekiGoster         = muhasebeFisCekiGoster;
window.muhasebeFisOverlayAc          = muhasebeFisOverlayAc;
window.muhasebeFisCekiKapat          = muhasebeFisCekiKapat;
window.muhasebeFisPdfYaz             = muhasebeFisPdfYaz;
window.muhasebeFisPdfIndir           = muhasebeFisPdfIndir;
window.renderMuhasebeFisListe        = renderMuhasebeFisListe;
window.muhasebeFisBul                = muhasebeFisBul;
window.muhasebeFisKalemFromPayload   = muhasebeFisKalemFromPayload;
window.muhasebeFisMamulCikisHareketiMi = muhasebeFisMamulCikisHareketiMi;
window.muhasebeFisKumasCikisHareketiMi = muhasebeFisKumasCikisHareketiMi;
window.muhasebeFisMuhasebeDisiHareketMi = muhasebeFisMuhasebeDisiHareketMi;
