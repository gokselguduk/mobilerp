/* ============================================================
   Stok Sayım Modülü  v20260918sayim13
   Sayılan adet = yeni stok. Fark hareket olarak yazılır,
   sayım raporu arşivlenir. Kayıt toplu + zaman aşımı ile gider.
   Telefonda kart düzeni; masaüstünde tablo.
   ============================================================ */

let _sayimTip = 'MAMUL';
let _sayimAra = '';
let _sayimKaydediliyor = false;
let _sayimEkran = 'SAYIM'; /* SAYIM | ARSIV | RAPOR */
let _sayimGirisler = {};
let _sayimParcalar = {};
let _sayimKayitli = {};
let _sayimAcikRaporId = null;
let _sayimMobilFiltre = 'SAYILACAK'; /* SAYILACAK | SAYILAN | TUMU */
let _sayimDurum = 'KAPALI'; /* KAPALI | AKTIF | DURAKLATILDI */
let _sayimOturumTip = null;

const SAYIM_OTURUM_LS = 'erp_stok_sayim_oturum_v1';

function sayimMobilMi() {
    try {
        return !!(window.ERP_MOBIL_LITE || document.body?.classList?.contains('erp-mobil-lite'));
    } catch (e) {
        return false;
    }
}

const SAYIM_ARSIV_LS = 'erp_stok_sayim_arsiv_v1';
const SAYIM_ARSIV_MAX = 60;
const SAYIM_AKIS_ISLEM = 'STOK_SAYIM_RAPOR';
let _sayimArsivCekiliyor = false;
let _sayimArsivCekildi = false;

function sayimEsc(s) {
    const d = document.createElement('span');
    d.textContent = String(s == null ? '' : s);
    return d.innerHTML;
}

function sayimKullanici() {
    try {
        return String(erpCurrentUser?.display_name || erpCurrentUser?.username || 'Sistem').trim() || 'Sistem';
    } catch (e) {
        return 'Sistem';
    }
}

function sayimOturumAktifMi() {
    return _sayimDurum === 'AKTIF';
}

function sayimOturumHepsiniOku() {
    try {
        const raw = localStorage.getItem(SAYIM_OTURUM_LS);
        const obj = raw ? JSON.parse(raw) : {};
        return obj && typeof obj === 'object' && !Array.isArray(obj) ? obj : {};
    } catch (e) {
        return {};
    }
}

function sayimOturumYukle(tip) {
    const s = sayimOturumHepsiniOku()[tip || _sayimTip] || {};
    _sayimDurum = (s.durum === 'AKTIF' || s.durum === 'DURAKLATILDI') ? s.durum : 'KAPALI';
    _sayimGirisler = s.girisler && typeof s.girisler === 'object' ? { ...s.girisler } : {};
    _sayimParcalar = s.parcalar && typeof s.parcalar === 'object' ? { ...s.parcalar } : {};
    _sayimKayitli = s.kayitli && typeof s.kayitli === 'object' ? { ...s.kayitli } : {};
    _sayimOturumTip = tip || _sayimTip;
}

function sayimOturumKaydet() {
    const all = sayimOturumHepsiniOku();
    all[_sayimTip] = {
        durum: _sayimDurum,
        girisler: _sayimGirisler,
        parcalar: _sayimParcalar,
        kayitli: _sayimKayitli,
        guncelleme: new Date().toISOString()
    };
    try { localStorage.setItem(SAYIM_OTURUM_LS, JSON.stringify(all)); } catch (e) {}
}

function sayimOturumTemizle() {
    _sayimDurum = 'KAPALI';
    _sayimGirisler = {};
    _sayimParcalar = {};
    _sayimKayitli = {};
    const all = sayimOturumHepsiniOku();
    delete all[_sayimTip];
    try { localStorage.setItem(SAYIM_OTURUM_LS, JSON.stringify(all)); } catch (e) {}
    _sayimOturumTip = _sayimTip;
}

function sayimOturumHazirla() {
    if (_sayimOturumTip === _sayimTip) return;
    sayimOturumYukle(_sayimTip);
}

function sayimSayilanAdet() {
    return Object.keys(_sayimKayitli || {}).length;
}

/* ---- Mamül / kumaş / iplik satırları ---- */

/**
 * Mamül mevcut = Mamül Depo listesinin gösterdiği bakiyenin aynısı (depoMamulBakiyeHesapla):
 * siparişe bağlı hareketler (müşteri siparişinin sevki, siparis_id dolu) Simteks stoğundan
 * düşmez. 18.09.2026: sayım bunları da düşüyordu — stokta 0 görünen Deve Tabanı İndigo
 * sayımda −42 görünüyordu (SP658'e sevk edilen 30 + 12 adet).
 */
function sayimMamulBakiyeOkuyucu() {
    if (typeof depoMamulBakiyeHesapla === 'function') {
        return (kod) => parseInt(depoMamulBakiyeHesapla(kod).adet, 10) || 0;
    }
    const bakiyeMap = {};
    (dataCache.kumas_stok || []).filter(kumasStokHareketiMamulDepoMu).forEach(r => {
        if (r.siparis_id != null && r.siparis_id !== '') return;
        const k = String(r.stok_kodu || '').trim().toUpperCase();
        if (!k) return;
        bakiyeMap[k] = (bakiyeMap[k] || 0) + (parseInt(r.cuval_sayisi || 0, 10) || 0);
    });
    return (kod) => bakiyeMap[String(kod || '').trim().toUpperCase()] || 0;
}

function sayimMamulSatirlariniOlustur() {
    const bakiye = sayimMamulBakiyeOkuyucu();

    const kutup = dataCache.kumas_kutuphanesi || [];
    const mamulKartlar = kutup.filter(k => typeof kumasKutuphanesiKartiMamulMu === 'function' && kumasKutuphanesiKartiMamulMu(k));
    const satirlar = [];
    const islendi = new Set();

    mamulKartlar.forEach(kart => {
        const kod = String(kart.desen_kodu || '').trim();
        if (!kod || islendi.has(kod)) return;
        const vNo = typeof mamulVaryantNoBul === 'function' ? mamulVaryantNoBul(kod) : 0;
        if (vNo > 0) {
            islendi.add(kod);
            return;
        }
        islendi.add(kod);
        const varyantlar = typeof mamulAnaVaryantKayitlariTopla === 'function'
            ? mamulAnaVaryantKayitlariTopla(kart)
            : [];
        if (varyantlar.length === 0) {
            const detay = typeof mamulTopluUrunDetayOlustur === 'function'
                ? mamulTopluUrunDetayOlustur(kart) : null;
            satirlar.push({
                stok_kodu: kod,
                kayit_kodu: kod,
                grup: detay?.grup || '',
                label: detay?.ad || kart.urun_adi || kart.desen_adi || '',
                renk: detay?.renk || kart.renk || '—',
                ebat: detay?.ebat || '—',
                mevcut: bakiye(kod),
                kart
            });
        } else {
            varyantlar.forEach(vKart => {
                const vKod = String(vKart.desen_kodu || '').trim();
                if (vKod) islendi.add(vKod);
                const detay = typeof mamulTopluUrunDetayOlustur === 'function'
                    ? mamulTopluUrunDetayOlustur(vKart) : null;
                satirlar.push({
                    stok_kodu: vKod || kod,
                    kayit_kodu: vKod || kod,
                    grup: detay?.grup || '',
                    label: detay?.ad || vKart.urun_adi || kart.urun_adi || '',
                    renk: detay?.renk || vKart.renk || '—',
                    ebat: detay?.ebat || '—',
                    mevcut: vKod ? bakiye(vKod) : 0,
                    kart: vKart
                });
            });
        }
    });

    return satirlar.sort((a, b) => a.stok_kodu.localeCompare(b.stok_kodu, 'tr', { numeric: true }));
}

function sayimKumasSatirlariniOlustur() {
    const gruplar = typeof kumasStokListeGruplariOlustur === 'function'
        ? kumasStokListeGruplariOlustur(dataCache.kumas_stok || [])
        : [];
    if (gruplar.length) {
        return gruplar.map(g => {
            const kod = String(g.stok_kodu || '').trim();
            const kart = typeof kumasKutuphanesiKartBul === 'function' ? kumasKutuphanesiKartBul(kod) : (g.kart || null);
            const tek = {
                tarak_eni: g.tarak_eni,
                atki_sikligi: g.atki_sikligi,
                cozgu_sikligi: g.cozgu_sikligi,
                atki_ipi: g.atki_ipi,
                cozgu_ipi: g.cozgu_ipi
            };
            if (typeof kumasKartTeknikDetay === 'function') {
                const kartTek = kumasKartTeknikDetay(kart || g);
                if (!tek.tarak_eni) tek.tarak_eni = kartTek.tarak_eni;
                if (!tek.atki_sikligi) tek.atki_sikligi = kartTek.atki_sikligi;
                if (!tek.cozgu_sikligi) tek.cozgu_sikligi = kartTek.cozgu_sikligi;
                if (!tek.atki_ipi) tek.atki_ipi = kartTek.atki_ipi;
                if (!tek.cozgu_ipi) tek.cozgu_ipi = kartTek.cozgu_ipi;
            }
            const terbiye = typeof kumasStokListeTerbiyeTur === 'function' ? kumasStokListeTerbiyeTur(g) : (g.terbiye || '');
            const anaGrup = typeof kumasStokListeAnaGrup === 'function' ? kumasStokListeAnaGrup(g) : (g.ana_grup || '');
            return {
                stok_kodu: kod,
                kayit_kodu: kod,
                grup: anaGrup,
                label: g.urun_adi || g.kumas_cinsi || '',
                kumas_cinsi: g.kumas_cinsi || '',
                terbiye: terbiye || '',
                tarak_eni: tek.tarak_eni || '',
                atki_sikligi: tek.atki_sikligi || '',
                cozgu_sikligi: tek.cozgu_sikligi || '',
                atki_ipi: tek.atki_ipi || '',
                cozgu_ipi: tek.cozgu_ipi || '',
                renk: g.renk || '',
                ebat: '',
                mevcut: Math.round((parseFloat(g.net_mt) || 0) * 100) / 100,
                kart: kart || g
            };
        }).sort((a, b) => a.stok_kodu.localeCompare(b.stok_kodu, 'tr', { numeric: true }));
    }

    const bakiyeMap = {};
    (dataCache.kumas_stok || []).filter(r => typeof kumasStokHareketiKumasDepoMu !== 'function' || kumasStokHareketiKumasDepoMu(r)).forEach(r => {
        const k = (r.stok_kodu || '').trim();
        if (!k) return;
        bakiyeMap[k] = (bakiyeMap[k] || 0) + (parseFloat(r.miktar_mt) || 0);
    });
    return (dataCache.kumas_kutuphanesi || [])
        .filter(k => {
            if (typeof kumasKutuphanesiKartiMamulMu === 'function' && kumasKutuphanesiKartiMamulMu(k)) return false;
            if (String(k.ana_grup || '').toUpperCase() === 'NUMUNE') return false;
            return true;
        })
        .map(k => {
            const kod = String(k.stok_kodu || k.desen_kodu || '').trim();
            const tek = typeof kumasKartTeknikDetay === 'function' ? kumasKartTeknikDetay(k) : {};
            return {
                stok_kodu: kod,
                kayit_kodu: kod,
                grup: k.ana_grup || '',
                label: k.urun_adi || k.desen_adi || k.kumas_cinsi || '',
                kumas_cinsi: k.kumas_cinsi || '',
                terbiye: k.terbiye || '',
                tarak_eni: tek.tarak_eni || '',
                atki_sikligi: tek.atki_sikligi || '',
                cozgu_sikligi: tek.cozgu_sikligi || '',
                atki_ipi: tek.atki_ipi || '',
                cozgu_ipi: tek.cozgu_ipi || '',
                renk: k.renk || '',
                ebat: '',
                mevcut: Math.round((bakiyeMap[kod] || 0) * 100) / 100,
                kart: k
            };
        })
        .sort((a, b) => a.stok_kodu.localeCompare(b.stok_kodu, 'tr', { numeric: true }));
}

function sayimIplikSatirlariniOlustur() {
    const ham = (typeof dataCache !== 'undefined' ? (dataCache.iplik_stok || []) : []);
    const satirlar = [];
    const pushLot = (opts) => {
        const kod = String(opts.stok_kodu || '').trim();
        if (!kod) return;
        const lotNo = String(opts.lot_no || 'LOTSUZ').trim() || 'LOTSUZ';
        const marka = String(opts.marka || 'GENEL').trim() || 'GENEL';
        const cins = String(opts.cins || '').trim();
        const iplikNo = String(opts.iplik_no || '').trim();
        const sayimKod = `${kod}||${lotNo}||${marka}`;
        satirlar.push({
            stok_kodu: sayimKod,
            kayit_kodu: kod,
            lot_no: lotNo,
            marka,
            cins,
            iplik_no: iplikNo,
            grup: marka || 'İplik',
            label: [iplikNo, cins].filter(Boolean).join(' · ') || kod,
            renk: opts.renk || '',
            ebat: '',
            mevcut: Math.round((parseFloat(opts.mevcut) || 0) * 100) / 100,
            kart: opts.kart || null
        });
    };

    if (typeof iplikStokListeGruplariOlustur === 'function') {
        const gruplar = iplikStokListeGruplariOlustur(ham) || [];
        gruplar.forEach(g => {
            const kod = String(g.stok_kodu || '').trim();
            const lots = (g.lots && g.lots.length)
                ? g.lots
                : [{ lot_no: 'LOTSUZ', marka: g.marka, cins: g.cins, net_kg: g.net_kg || 0 }];
            lots.forEach(lot => {
                pushLot({
                    stok_kodu: kod,
                    lot_no: lot.lot_no,
                    marka: lot.marka || g.marka,
                    cins: lot.cins || g.cins,
                    iplik_no: g.iplik_no,
                    mevcut: lot.net_kg != null ? lot.net_kg : lot.total_kg,
                    kart: null
                });
            });
        });
        if (satirlar.length) {
            return satirlar.sort((a, b) =>
                String(a.kayit_kodu).localeCompare(String(b.kayit_kodu), 'tr', { numeric: true })
                || String(a.lot_no).localeCompare(String(b.lot_no), 'tr', { numeric: true })
            );
        }
    }

    // Yedek: kart + lot meta / hareket toplamı
    const bakiyeMap = {};
    ham.forEach(r => {
        const k = (r.stok_kodu || '').trim();
        if (!k) return;
        const lotNo = String(r.lot_no || 'LOTSUZ').trim() || 'LOTSUZ';
        const marka = String(r.marka || 'GENEL').trim() || 'GENEL';
        const key = `${k}||${lotNo}||${marka}`;
        bakiyeMap[key] = (bakiyeMap[key] || 0) + (parseFloat(r.miktar_kg) || 0);
    });
    const kartlar = typeof iplikKartlariListe === 'function' ? iplikKartlariListe() : [];
    const gorulen = new Set();
    (kartlar || []).forEach(k => {
        const kod = String(k.stok_kodu || '').trim();
        if (!kod) return;
        const lots = typeof iplikKartLotlariAl === 'function' ? iplikKartLotlariAl(k) : [];
        const lotList = (lots && lots.length) ? lots : [{ lot_no: k.lot_no || 'LOTSUZ', marka: k.marka, cins: k.cins, miktar_kg: 0 }];
        lotList.forEach(lot => {
            const lotNo = String(lot.lot_no || 'LOTSUZ').trim() || 'LOTSUZ';
            const marka = String(lot.marka || k.marka || 'GENEL').trim() || 'GENEL';
            const key = `${kod}||${lotNo}||${marka}`;
            gorulen.add(key);
            const kartKg = parseFloat(lot.miktar_kg) || 0;
            const hareketKg = bakiyeMap[key];
            pushLot({
                stok_kodu: kod,
                lot_no: lotNo,
                marka,
                cins: lot.cins || k.cins,
                iplik_no: k.iplik_no,
                mevcut: hareketKg != null ? hareketKg : kartKg,
                kart: k
            });
        });
    });
    Object.keys(bakiyeMap).forEach(key => {
        if (gorulen.has(key)) return;
        const [kod, lotNo, marka] = key.split('||');
        pushLot({ stok_kodu: kod, lot_no: lotNo, marka, mevcut: bakiyeMap[key] });
    });
    return satirlar.sort((a, b) =>
        String(a.kayit_kodu).localeCompare(String(b.kayit_kodu), 'tr', { numeric: true })
        || String(a.lot_no).localeCompare(String(b.lot_no), 'tr', { numeric: true })
    );
}

function sayimSatirlariOlustur() {
    if (_sayimTip === 'MAMUL') return sayimMamulSatirlariniOlustur();
    if (_sayimTip === 'KUMAS') return sayimKumasSatirlariniOlustur();
    return sayimIplikSatirlariniOlustur();
}

function sayimFiltreleSatirlar(rows) {
    const q = erpAramaKatla(_sayimAra).trim();
    if (!q) return rows;
    return rows.filter(r => {
        const blob = erpAramaKatla([r.stok_kodu, r.kayit_kodu, r.lot_no, r.label, r.grup, r.marka, r.cins, r.iplik_no,
            r.kumas_cinsi, r.terbiye, r.renk, r.ebat,
            r.tarak_eni, r.atki_sikligi, r.cozgu_sikligi, r.atki_ipi, r.cozgu_ipi,
            r.kart?.firma, r.kart?.marka].join(' '));
        return blob.includes(q);
    });
}

function sayimBirim() {
    if (_sayimTip === 'MAMUL') return 'ad';
    if (_sayimTip === 'KUMAS') return 'mt';
    return 'kg';
}

function sayimKolonSayisi() {
    if (_sayimTip === 'MAMUL') return 8;
    if (_sayimTip === 'KUMAS') return 13;
    return 7;
}

function sayimTheadHtml() {
    if (_sayimTip === 'MAMUL') {
        return `<th>Ürün grubu</th><th>Stok kodu</th><th>Ürün</th><th>Ürün renk</th><th>Ürün ebat</th>
                <th class="num">Stok</th><th class="num">Sayılan</th><th class="num">Fark</th>`;
    }
    if (_sayimTip === 'KUMAS') {
        return `<th>Ana grup</th><th>Stok kodu</th><th>Ürün</th><th>Kumaş cinsi</th><th>Terbiye türü</th>
                <th>Tarak eni</th><th>Atkı sıklığı</th><th>Çözgü sıklığı</th><th>Atkı ipi</th><th>Çözgü ipi</th>
                <th class="num">Stok</th><th class="num">Sayılan</th><th class="num">Fark</th>`;
    }
    return `<th>Stok kodu</th><th>Lot</th><th>Marka</th><th>Ürün</th><th class="num">Stok</th><th class="num">Sayılan</th><th class="num">Fark</th>`;
}

function sayimYuvarla(n, mamul) {
    const x = Number(n) || 0;
    return mamul ? Math.round(x) : Math.round(x * 100) / 100;
}

/** Mobil klavyede virgül / boşluk gelebilir */
function sayimParseSayi(raw) {
    let s = String(raw == null ? '' : raw).trim();
    if (!s) return NaN;
    s = s.replace(/\s+/g, '').replace(/−/g, '-');
    if (s.includes(',') && s.includes('.')) {
        // 1.234,5 → 1234.5
        s = s.replace(/\./g, '').replace(',', '.');
    } else if (s.includes(',')) {
        s = s.replace(',', '.');
    }
    const n = parseFloat(s);
    return Number.isFinite(n) ? n : NaN;
}

function sayimKayitliMi(kod) {
    return !!_sayimKayitli[String(kod || '').trim()];
}

function sayimParcalarAl(kod) {
    const arr = _sayimParcalar[String(kod || '').trim()];
    return Array.isArray(arr) ? arr.slice() : [];
}

function sayimParcaToplam(kod) {
    return sayimParcalarAl(kod).reduce((s, n) => s + (Number(n) || 0), 0);
}

function sayimParcaYazi(n, mamul) {
    const x = sayimYuvarla(n, mamul);
    return mamul ? x.toLocaleString('tr-TR') : x.toLocaleString('tr-TR', { maximumFractionDigits: 1 });
}

function sayimMobilFiltrele(rows) {
    if (!sayimMobilMi()) return rows;
    if (_sayimMobilFiltre === 'SAYILAN') {
        return rows.filter(r => sayimKayitliMi(r.stok_kodu));
    }
    if (_sayimMobilFiltre === 'SAYILACAK' || _sayimMobilFiltre === 'STOKLU') {
        return rows.filter(r => {
            if (sayimKayitliMi(r.stok_kodu)) return false;
            return Number(r.mevcut) !== 0;
        });
    }
    return rows.filter(r => !sayimKayitliMi(r.stok_kodu));
}

function sayimKartMeta(r) {
    if (_sayimTip === 'MAMUL') {
        return [r.renk && r.renk !== '—' ? r.renk : '', r.ebat && r.ebat !== '—' ? r.ebat : ''].filter(Boolean).join(' · ');
    }
    if (_sayimTip === 'KUMAS') {
        return [r.kumas_cinsi, r.terbiye].filter(x => x && x !== '—').join(' · ');
    }
    return [
        r.lot_no && r.lot_no !== 'LOTSUZ' ? ('Lot ' + r.lot_no) : '',
        r.marka && r.marka !== '—' ? r.marka : '',
        r.cins && r.cins !== '—' ? r.cins : ''
    ].filter(Boolean).join(' · ');
}

function sayimKartHtml(r) {
    const mamul = _sayimTip === 'MAMUL';
    const birim = sayimBirim();
    const mevcut = sayimYuvarla(r.mevcut, mamul);
    const kayitli = sayimKayitliMi(r.stok_kodu);
    const parcalar = sayimParcalarAl(r.stok_kodu);
    const sayilan = kayitli ? sayimParcaToplam(r.stok_kodu) : null;
    const dolu = kayitli && sayilan != null && !isNaN(sayilan);
    let farkYazi = '';
    let farkCls = '';
    if (dolu) {
        const fark = sayimYuvarla(sayilan - mevcut, mamul);
        farkYazi = fark === 0 ? '0' : (fark > 0 ? '+' + fark : String(fark));
        farkCls = fark > 0 ? ' fark-artis' : fark < 0 ? ' fark-azalis' : '';
    }
    const qtyYazi = mamul
        ? mevcut.toLocaleString('tr-TR')
        : mevcut.toLocaleString('tr-TR', { maximumFractionDigits: 1 });
    const meta = sayimKartMeta(r);
    const kod = sayimEsc(r.stok_kodu);
    const gosterKod = sayimEsc(r.kayit_kodu || r.stok_kodu);
    const parcaHtml = parcalar.map(n => `<span class="sayim-parca">${sayimParcaYazi(n, mamul)}</span>`).join('<span class="sayim-parca-arti">+</span>');
    const ekstraGoster = kayitli && _sayimMobilFiltre === 'SAYILAN' && sayimOturumAktifMi();
    if (kayitli) {
        return `<article class="sayim-kart sayim-kart--dolu sayim-kart--kayitli${mevcut === 0 ? ' sayim-kart--sifir' : ''}" data-kod="${kod}">
            <div class="sayim-kart-ust">
                <div class="sayim-kart-bilgi">
                    <div class="sayim-kart-ad">${sayimEsc(r.label || r.kayit_kodu || r.stok_kodu)}</div>
                    <div class="sayim-kart-meta">
                        ${gosterKod ? `<span class="sayim-kod">${gosterKod}</span>` : ''}
                        ${meta ? `<span>${sayimEsc(meta)}</span>` : ''}
                    </div>
                </div>
                <div class="sayim-kart-toplam">
                    <strong>${sayimParcaYazi(sayilan, mamul)}</strong>
                    <em>${birim}</em>
                </div>
            </div>
            <div class="sayim-kart-parcalar">${parcaHtml || `<span class="sayim-parca">${sayimParcaYazi(0, mamul)}</span>`}</div>
            <div class="sayim-kart-alt">
                <span class="sayim-kart-stok sayim-kart-stok--pasif">${qtyYazi}<em>${birim} stok</em></span>
                <span class="sayim-kart-fark${farkCls}">${farkYazi}</span>
            </div>
            ${ekstraGoster ? `<div class="sayim-ekle-panel" hidden>
                <input type="text" class="sayim-ekle-inp" inputmode="decimal" enterkeyhint="done"
                       placeholder="Ekstra" autocomplete="off" aria-label="Ekstra adet"
                       onkeydown="if(event.key==='Enter'){event.preventDefault();stokSayimEkleUygula(this)}">
                <button type="button" class="sayim-kart-btn sayim-kart-btn--ekle" onclick="stokSayimEkleUygula(this)">Ekle</button>
            </div>
            <button type="button" class="sayim-kart-btn sayim-kart-btn--ekle-ac" onclick="stokSayimEkleAc(this)">Stok sayımına ekle</button>` : ''}
        </article>`;
    }
    const kilitli = !sayimOturumAktifMi();
    const taslak = _sayimGirisler[r.stok_kodu];
    const taslakVal = (taslak != null && String(taslak).trim() !== '') ? String(taslak) : '';
    const taslakN = taslakVal !== '' ? sayimParseSayi(taslakVal) : NaN;
    let taslakFarkYazi = '';
    let taslakFarkCls = '';
    if (Number.isFinite(taslakN)) {
        const fark = sayimYuvarla(taslakN - mevcut, mamul);
        taslakFarkYazi = fark === 0 ? '0' : (fark > 0 ? '+' + fark : String(fark));
        taslakFarkCls = fark > 0 ? ' fark-artis' : fark < 0 ? ' fark-azalis' : '';
    }
    return `<article class="sayim-kart${mevcut === 0 ? ' sayim-kart--sifir' : ''}${kilitli ? ' sayim-kart--kilit' : ''}${Number.isFinite(taslakN) ? ' sayim-kart--dolu' : ''}" data-kod="${kod}">
        <div class="sayim-kart-ust">
            <div class="sayim-kart-bilgi">
                <div class="sayim-kart-ad">${sayimEsc(r.label || r.kayit_kodu || r.stok_kodu)}</div>
                <div class="sayim-kart-meta">
                    ${gosterKod ? `<span class="sayim-kod">${gosterKod}</span>` : ''}
                    ${meta ? `<span>${sayimEsc(meta)}</span>` : ''}
                </div>
            </div>
            <div class="sayim-kart-giris">
                <label class="sayim-kart-say">
                    <input type="text" class="sayim-inp" inputmode="decimal" enterkeyhint="done"
                           data-kod="${kod}"
                           data-kayitkod="${sayimEsc(r.kayit_kodu)}"
                           data-label="${sayimEsc(r.label)}"
                           data-mevcut="${mevcut}"
                           value="${sayimEsc(taslakVal)}"
                           placeholder="0"
                           autocomplete="off"
                           aria-label="Sayılan"
                           ${kilitli ? 'disabled' : ''}
                           oninput="stokSayimFarkGuncelle(this)"
                           onkeydown="if(event.key==='Enter'){event.preventDefault();stokSayimSatirKaydet(this)}">
                </label>
                <button type="button" class="sayim-kart-btn sayim-kart-btn--kaydet" onclick="stokSayimSatirKaydet(this)" ${kilitli ? 'disabled' : ''}>Kaydet</button>
            </div>
        </div>
        <div class="sayim-kart-alt">
            <button type="button" class="sayim-kart-stok" onclick="stokSayimStokKopyala(this)" title="Stoğu sayılana kopyala" ${kilitli ? 'disabled' : ''}>
                ${qtyYazi}<em>${birim}</em>
            </button>
            <span class="sayim-kart-fark${taslakFarkCls}">${taslakFarkYazi}</span>
        </div>
    </article>`;
}

function sayimKartListeHtml(rows) {
    if (!rows.length) {
        const mesaj = _sayimMobilFiltre === 'SAYILAN'
            ? 'Henüz sayılan ürün yok. Sayılacak listeden kaydedin.'
            : (_sayimMobilFiltre === 'SAYILACAK' || _sayimMobilFiltre === 'STOKLU')
                ? 'Sayılacak ürün kalmadı. Tümü ile sıfır stokluları da görebilirsiniz.'
            : 'Sayılacak ürün kalmadı.';
        return `<div class="sayim-bos-kutu">${mesaj}</div>`;
    }
    const map = new Map();
    rows.forEach(r => {
        const g = String(r.grup || r.ana_grup || 'Diğer').trim() || 'Diğer';
        if (!map.has(g)) map.set(g, []);
        map.get(g).push(r);
    });
    let html = '';
    map.forEach((list, g) => {
        html += `<div class="sayim-grup-bas">${sayimEsc(g)} · ${list.length}</div>`;
        html += list.map(sayimKartHtml).join('');
    });
    return html;
}

function sayimListeHtml(rows) {
    return sayimMobilMi() ? sayimKartListeHtml(rows) : sayimTabloHtml(rows);
}

function sayimChipBarHtml(allRows, gorunenN) {
    const chips = [
        { id: 'SAYILACAK', lbl: 'Sayılacak' },
        { id: 'SAYILAN', lbl: 'Sayılan' },
        { id: 'TUMU', lbl: 'Tümü' }
    ];
    const { sayilanN, sayilacakN } = sayimMobilSayilari(allRows);
    const ozet = _sayimMobilFiltre === 'SAYILAN'
        ? `${sayilanN} sayıldı`
        : _sayimMobilFiltre === 'TUMU'
            ? `${gorunenN}`
            : `${sayilacakN} kaldı`;
    return `<div class="sayim-chip-bar">
        ${chips.map(c => `<button type="button" class="sayim-chip${_sayimMobilFiltre === c.id ? ' aktif' : ''}" onclick="stokSayimMobilFiltre('${c.id}')">${c.lbl}${c.id === 'SAYILAN' && sayilanN ? ' · ' + sayilanN : ''}</button>`).join('')}
        <span class="sayim-chip-ozet">${ozet}</span>
    </div>`;
}

function sayimTabloHtml(rows) {
    const mamul = _sayimTip === 'MAMUL';
    const kumas = _sayimTip === 'KUMAS';
    const birim = sayimBirim();

    if (!rows.length) {
        return `<div class="ms-table-wrap"><table class="ms-table sayim-tablo">
            <thead><tr>${sayimTheadHtml()}</tr></thead>
            <tbody><tr><td colspan="${sayimKolonSayisi()}" style="text-align:center;padding:24px;color:#888">Stokta kartlı ürün bulunamadı</td></tr></tbody>
        </table></div>`;
    }

    const tbody = rows.map((r, i) => {
        const mevcut = sayimYuvarla(r.mevcut, mamul);
        const qtyCls = mevcut < 0 ? ' is-neg' : mevcut === 0 ? ' is-zero' : '';
        const qtyYazi = mamul
            ? mevcut.toLocaleString('tr-TR')
            : mevcut.toLocaleString('tr-TR', { maximumFractionDigits: 1 });
        const girilen = _sayimGirisler[r.stok_kodu];
        const sayilan = girilen == null || girilen === '' ? null : parseFloat(girilen);
        let farkYazi = '—';
        let farkCls = 'sayim-td-fark';
        if (sayilan != null && !isNaN(sayilan)) {
            const fark = sayimYuvarla(sayilan - mevcut, mamul);
            farkYazi = fark === 0 ? '0' : (fark > 0 ? '+' + fark : String(fark));
            farkCls += fark > 0 ? ' fark-artis' : fark < 0 ? ' fark-azalis' : '';
        }
        let cells = '';
        if (mamul || kumas) cells += `<td class="ms-grup">${sayimEsc(r.grup || '—')}</td>`;
        const kodGoster = (_sayimTip === 'IPLIK') ? (r.kayit_kodu || r.stok_kodu) : r.stok_kodu;
        cells += `<td class="ms-kod">${sayimEsc(kodGoster)}</td>`;
        if (_sayimTip === 'IPLIK') {
            cells += `<td class="ms-ozellik">${sayimEsc(r.lot_no && r.lot_no !== 'LOTSUZ' ? r.lot_no : '—')}</td>
                      <td class="ms-ozellik">${sayimEsc(r.marka || '—')}</td>`;
        }
        cells += `<td><div class="ms-name">${sayimEsc(r.label)}</div></td>`;
        if (mamul) {
            cells += `<td class="ms-ozellik">${sayimEsc(r.renk)}</td>
                      <td class="ms-ozellik">${sayimEsc(r.ebat)}</td>`;
        }
        if (kumas) {
            cells += `<td class="ms-ozellik">${sayimEsc(r.kumas_cinsi || '—')}</td>
                      <td class="ms-ozellik">${sayimEsc(r.terbiye || '—')}</td>
                      <td class="ms-teknik">${sayimEsc(r.tarak_eni || '—')}</td>
                      <td class="ms-teknik">${sayimEsc(r.atki_sikligi || '—')}</td>
                      <td class="ms-teknik">${sayimEsc(r.cozgu_sikligi || '—')}</td>
                      <td class="ms-teknik">${sayimEsc(r.atki_ipi || '—')}</td>
                      <td class="ms-teknik">${sayimEsc(r.cozgu_ipi || '—')}</td>`;
        }
        cells += `<td class="num"><span class="ms-qty${qtyCls}">${qtyYazi}<em>${birim}</em></span></td>
                  <td class="sayim-td-input" onclick="event.stopPropagation()">
                      <input type="number" class="sayim-inp"
                             data-kod="${sayimEsc(r.stok_kodu)}"
                             data-kayitkod="${sayimEsc(r.kayit_kodu)}"
                             data-label="${sayimEsc(r.label)}"
                             data-mevcut="${mevcut}"
                             value="${sayilan == null || isNaN(sayilan) ? '' : sayimEsc(girilen)}"
                             placeholder="—" step="any"
                             ${sayimOturumAktifMi() ? '' : 'disabled'}
                             oninput="stokSayimFarkGuncelle(this, ${i})">
                  </td>
                  <td class="${farkCls}" id="sayim-fark-${i}">${farkYazi}</td>`;
        return `<tr class="sayim-row">${cells}</tr>`;
    }).join('');

    return `<div class="ms-table-wrap"><table class="ms-table sayim-tablo">
        <thead><tr>${sayimTheadHtml()}</tr></thead>
        <tbody>${tbody}</tbody>
    </table></div>`;
}

function sayimTipEtiket(tip) {
    if (tip === 'MAMUL') return 'Mamül';
    if (tip === 'KUMAS') return 'Kumaş';
    if (tip === 'IPLIK') return 'İplik';
    return tip || '—';
}

function sayimSayiYazi(n, birim) {
    const x = Number(n) || 0;
    const s = birim === 'ad'
        ? Math.round(x).toLocaleString('tr-TR')
        : x.toLocaleString('tr-TR', { maximumFractionDigits: 1 });
    return birim ? `${s} ${birim}` : s;
}

function sayimUstSekmeHtml() {
    const raporAcik = _sayimEkran === 'RAPOR' || _sayimEkran === 'ARSIV';
    const mobil = sayimMobilMi();
    const tips = [
        { val: 'IPLIK', lbl: 'İplik' },
        { val: 'KUMAS', lbl: 'Kumaş' },
        { val: 'MAMUL', lbl: 'Mamül' }
    ];
    const tipBtns = tips.map(t =>
        `<button type="button" class="sayim-tip-btn${!raporAcik && _sayimTip === t.val ? ' aktif' : ''}" onclick="stokSayimTipDegistir('${t.val}')">${t.lbl}</button>`
    ).join('');
    const raporPasif = _sayimDurum === 'AKTIF';
    return `<div class="sayim-tip-toggle${mobil ? ' sayim-tip-toggle--mobil' : ''}">
        ${tipBtns}
        <button type="button" class="sayim-tip-btn sayim-tip-btn--rapor${raporAcik ? ' aktif' : ''}${raporPasif ? ' pasif' : ''}" onclick="stokSayimRaporSekmesiAc()">Rapor</button>
    </div>`;
}

function sayimOturumBarHtml() {
    const n = sayimSayilanAdet();
    const tip = sayimTipEtiket(_sayimTip);
    if (_sayimDurum === 'KAPALI') {
        return `<div class="sayim-oturum sayim-oturum--kapali" id="sayim-oturum-bar">
            <button type="button" class="sayim-kaydet-btn" onclick="stokSayimOturumBaslat()">Sayım başlasın</button>
            <span class="sayim-info">Sayıma başlayınca ürünleri tek tek kaydedin. Rapor ancak tamamlanınca oluşur.</span>
        </div>`;
    }
    if (_sayimDurum === 'DURAKLATILDI') {
        return `<div class="sayim-oturum sayim-oturum--duraklat" id="sayim-oturum-bar">
            <div class="sayim-oturum-durum" id="sayim-oturum-durum">Sayım duraklatıldı · ${tip} · ${n} kalem bekliyor</div>
            <button type="button" class="sayim-kaydet-btn sayim-kaydet-btn--devam" onclick="stokSayimOturumBaslat()">Sayım başlasın</button>
            <button type="button" class="sayim-kaydet-btn" id="sayim-kaydet-btn" onclick="stokSayimKaydet()">Sayım tamamlandı</button>
        </div>`;
    }
    return `<div class="sayim-oturum sayim-oturum--aktif" id="sayim-oturum-bar">
        <div class="sayim-oturum-durum" id="sayim-oturum-durum">Sayım sürüyor · ${tip} · ${n} kalem</div>
        <div class="sayim-oturum-acts">
            <button type="button" class="sayim-kaydet-btn sayim-kaydet-btn--duraklat" onclick="stokSayimOturumDuraklat()">Duraklat</button>
            <button type="button" class="sayim-kaydet-btn" id="sayim-kaydet-btn" onclick="stokSayimKaydet()">Sayım tamamlandı</button>
        </div>
    </div>`;
}

function renderStokSayim() {
    const list = document.getElementById('main-list');
    if (!list) return;
    sayimOturumHazirla();
    if (!_sayimArsivCekildi && !_sayimArsivCekiliyor) {
        sayimArsivSunucudanCek({ render: true });
    }
    if (_sayimEkran === 'RAPOR' || _sayimEkran === 'ARSIV') {
        list.innerHTML = sayimRaporEkranHtml();
        return;
    }

    const mobil = sayimMobilMi();
    const allRows = sayimSatirlariOlustur();
    const rows = sayimMobilFiltrele(sayimFiltreleSatirlar(allRows));
    const oturumCls = ' sayim-shell--' + String(_sayimDurum || 'KAPALI').toLowerCase();

    const tipCls = ' sayim-shell--' + String(_sayimTip || 'MAMUL').toLowerCase();
    list.innerHTML = `<div class="sayim-shell${mobil ? ' sayim-shell--mobil' : ''}${tipCls}${oturumCls}">
        <div class="sayim-sticky">
            <div class="sayim-header">
                ${mobil ? '' : '<h3 class="sayim-baslik">Stok Sayım</h3>'}
                ${sayimUstSekmeHtml()}
            </div>
            ${sayimOturumBarHtml()}
            <div class="sayim-ara-bar">
                <input type="search" class="sayim-ara-inp" id="sayim-ara"
                       placeholder="${mobil ? 'Ara' : 'Stok kodu, ürün, kumaş cinsi, terbiye ara...'}"
                       value="${sayimEsc(_sayimAra)}" oninput="stokSayimAraDegisti(this.value)"
                       enterkeyhint="search" autocomplete="off">
            </div>
            ${mobil ? sayimChipBarHtml(allRows, rows.length) : `<div class="sayim-ozet" id="sayim-ozet">${rows.length} / ${allRows.length} kalem</div>`}
        </div>
        <div class="sayim-tablo-wrap" id="sayim-tablo-wrap">${sayimListeHtml(rows)}</div>
    </div>`;
    sayimInfoGuncelle();
}

function stokSayimRaporSekmesiAc() {
    if (_sayimDurum === 'AKTIF') {
        if (typeof erpToast === 'function') erpToast('Sayım sürüyor. Rapora bakmak için önce duraklatın.', 'info');
        return;
    }
    const list = sayimArsivOku();
    if (!_sayimAcikRaporId && list.length) _sayimAcikRaporId = list[0].id;
    _sayimEkran = 'RAPOR';
    renderStokSayim();
}
window.stokSayimRaporSekmesiAc = stokSayimRaporSekmesiAc;

function stokSayimEkranDegistir(ekran) {
    if (ekran === 'RAPOR' || ekran === 'ARSIV') stokSayimRaporSekmesiAc();
    else {
        _sayimEkran = 'SAYIM';
        _sayimAcikRaporId = null;
        renderStokSayim();
    }
}
window.stokSayimEkranDegistir = stokSayimEkranDegistir;

function stokSayimTipDegistir(tip) {
    if (_sayimDurum === 'AKTIF') _sayimDurum = 'DURAKLATILDI';
    sayimOturumKaydet();
    _sayimTip = tip;
    _sayimAra = '';
    _sayimEkran = 'SAYIM';
    _sayimAcikRaporId = null;
    sayimOturumYukle(tip);
    renderStokSayim();
}
window.stokSayimTipDegistir = stokSayimTipDegistir;

function sayimListeYenile() {
    const wrap = document.getElementById('sayim-tablo-wrap');
    if (!wrap) return;
    const allRows = sayimSatirlariOlustur();
    const rows = sayimMobilFiltrele(sayimFiltreleSatirlar(allRows));
    wrap.innerHTML = sayimListeHtml(rows);
    const oz = document.getElementById('sayim-ozet');
    if (oz) oz.textContent = `${rows.length} / ${allRows.length} kalem`;
    const chipBar = document.querySelector('.sayim-chip-bar');
    if (chipBar) chipBar.outerHTML = sayimChipBarHtml(allRows, rows.length);
    const durumEl = document.getElementById('sayim-oturum-durum');
    if (durumEl) {
        const n = sayimSayilanAdet();
        const tip = sayimTipEtiket(_sayimTip);
        durumEl.textContent = _sayimDurum === 'DURAKLATILDI'
            ? `Sayım duraklatıldı · ${tip} · ${n} kalem bekliyor`
            : `Sayım sürüyor · ${tip} · ${n} kalem`;
    }
    sayimInfoGuncelle();
}

function stokSayimAraDegisti(val) {
    _sayimAra = val;
    if (typeof debounce === 'function') debounce('sayimAra', sayimListeYenile, 250);
    else sayimListeYenile();
}
window.stokSayimAraDegisti = stokSayimAraDegisti;

function stokSayimMobilFiltre(id) {
    _sayimMobilFiltre = id;
    renderStokSayim();
}
window.stokSayimMobilFiltre = stokSayimMobilFiltre;

function stokSayimOturumBaslat() {
    sayimOturumHazirla();
    _sayimDurum = 'AKTIF';
    _sayimEkran = 'SAYIM';
    sayimOturumKaydet();
    if (typeof erpToast === 'function') erpToast('Sayım başladı. Ürünleri tek tek kaydedin; rapor henüz oluşmaz.', 'success');
    renderStokSayim();
}
window.stokSayimOturumBaslat = stokSayimOturumBaslat;

function stokSayimOturumDuraklat() {
    if (_sayimDurum !== 'AKTIF') return;
    _sayimDurum = 'DURAKLATILDI';
    sayimOturumKaydet();
    if (typeof erpToast === 'function') erpToast('Sayım duraklatıldı. Girilenler bekliyor, rapor hazırlanmadı.', 'info');
    renderStokSayim();
}
window.stokSayimOturumDuraklat = stokSayimOturumDuraklat;

function stokSayimStokKopyala(btn) {
    const kart = btn.closest('.sayim-kart');
    const inp = kart?.querySelector('.sayim-inp');
    if (!inp) return;
    inp.value = inp.dataset.mevcut || '0';
    stokSayimFarkGuncelle(inp);
    try { inp.focus(); inp.select(); } catch (e) {}
}
window.stokSayimStokKopyala = stokSayimStokKopyala;

function sayimSatirToplamYaz(kod) {
    const key = String(kod || '').trim();
    if (!key) return;
    _sayimKayitli[key] = true;
    _sayimGirisler[key] = String(sayimParcaToplam(key));
}

/** Satırın sayısını yazar (ekran yok): { ok, mesaj } — masaüstü kutusu ve yeni mobil bunu çağırır. */
function stokSayimSayiYaz(kod, raw) {
    if (!sayimOturumAktifMi()) return { ok: false, mesaj: _sayimDurum === 'DURAKLATILDI' ? 'Sayım duraklatıldı. Devam için Sayım başlasın.' : 'Önce sayımı başlatın.' };
    kod = String(kod || '').trim();
    if (!kod) return { ok: false, mesaj: '' };
    if (String(raw == null ? '' : raw).trim() === '') return { ok: false, mesaj: 'Sayılan adeti girin.', odak: true };
    const n = sayimParseSayi(raw);
    if (!Number.isFinite(n) || n < 0) return { ok: false, mesaj: 'Geçerli bir adet girin.', odak: true };
    _sayimParcalar[kod] = [sayimYuvarla(n, _sayimTip === 'MAMUL')];
    sayimSatirToplamYaz(kod);
    sayimOturumKaydet();
    return { ok: true, mesaj: 'Ürün sayıma eklendi. Rapor henüz oluşmadı.' };
}
/** Sayılmış satıra ek parça ekler (ekran yok): { ok, mesaj } */
function stokSayimSayiEkle(kod, raw) {
    if (!sayimOturumAktifMi()) return { ok: false, mesaj: 'Ekstra eklemek için sayımın açık olması gerekir.' };
    kod = String(kod || '').trim();
    if (!kod) return { ok: false, mesaj: '' };
    const n = sayimParseSayi(raw);
    if (!Number.isFinite(n) || n <= 0) return { ok: false, mesaj: 'Eklenecek adeti girin.', odak: true };
    const parcalar = sayimParcalarAl(kod);
    parcalar.push(sayimYuvarla(n, _sayimTip === 'MAMUL'));
    _sayimParcalar[kod] = parcalar;
    sayimSatirToplamYaz(kod);
    sayimOturumKaydet();
    return { ok: true, mesaj: '' };
}
/** Telefon süzgeç sayıları: sayılan / sayılacak (stoğu sıfır olmayan, sayılmamış) */
function sayimMobilSayilari(allRows) {
    return {
        sayilanN: (allRows || []).filter(r => sayimKayitliMi(r.stok_kodu)).length,
        sayilacakN: (allRows || []).filter(r => !sayimKayitliMi(r.stok_kodu) && Number(r.mevcut) !== 0).length
    };
}
function stokSayimSatirKaydet(el) {
    try {
        if (!sayimOturumAktifMi()) {
            if (typeof erpToast === 'function') erpToast(_sayimDurum === 'DURAKLATILDI' ? 'Sayım duraklatıldı. Devam için Sayım başlasın.' : 'Önce sayımı başlatın.', 'info');
            return;
        }
        const node = el && el.nodeType === 1 ? el : (el && el.target) || null;
        if (!node || typeof node.closest !== 'function') return;
        const kart = node.closest('.sayim-kart');
        const inp = (kart && kart.querySelector('.sayim-inp')) || (node.classList && node.classList.contains('sayim-inp') ? node : null);
        const kod = String((kart && kart.dataset.kod) || (inp && inp.dataset.kod) || '').trim();
        if (!kod || !inp) return;
        const s = stokSayimSayiYaz(kod, inp.value);
        if (!s.ok) {
            if (s.mesaj && typeof erpToast === 'function') erpToast(s.mesaj, 'info');
            if (s.odak) { try { inp.focus(); } catch (e) {} }
            return;
        }
        if (typeof erpToast === 'function') erpToast(s.mesaj, 'success');
        sayimListeYenile();
    } catch (e) {
        console.error('stokSayimSatirKaydet', e);
        if (typeof erpToast === 'function') erpToast('Kayıt sırasında hata: ' + (e && e.message ? e.message : e), 'error');
    }
}
window.stokSayimSatirKaydet = stokSayimSatirKaydet;

function stokSayimEkleAc(btn) {
    if (!sayimOturumAktifMi()) {
        if (typeof erpToast === 'function') erpToast('Ekstra eklemek için sayımın açık olması gerekir.', 'info');
        return;
    }
    const kart = btn.closest('.sayim-kart');
    const panel = kart && kart.querySelector('.sayim-ekle-panel');
    if (!panel) return;
    panel.hidden = false;
    btn.hidden = true;
    const inp = panel.querySelector('.sayim-ekle-inp');
    if (inp) {
        inp.value = '';
        try { inp.focus(); } catch (e) {}
    }
}
window.stokSayimEkleAc = stokSayimEkleAc;

function stokSayimEkleUygula(el) {
    try {
        if (!sayimOturumAktifMi()) {
            if (typeof erpToast === 'function') erpToast('Ekstra eklemek için sayımın açık olması gerekir.', 'info');
            return;
        }
        const node = el && el.nodeType === 1 ? el : (el && el.target) || null;
        if (!node || typeof node.closest !== 'function') return;
        const kart = node.closest('.sayim-kart');
        const kod = String((kart && kart.dataset.kod) || '').trim();
        const inp = (kart && kart.querySelector('.sayim-ekle-inp')) || (node.classList && node.classList.contains('sayim-ekle-inp') ? node : null);
        if (!kod || !inp) return;
        const s = stokSayimSayiEkle(kod, inp.value);
        if (!s.ok) {
            if (s.mesaj && typeof erpToast === 'function') erpToast(s.mesaj, 'info');
            if (s.odak) { try { inp.focus(); } catch (e) {} }
            return;
        }
        sayimListeYenile();
    } catch (e) {
        console.error('stokSayimEkleUygula', e);
        if (typeof erpToast === 'function') erpToast('Ekleme sırasında hata: ' + (e && e.message ? e.message : e), 'error');
    }
}
window.stokSayimEkleUygula = stokSayimEkleUygula;

function stokSayimFarkGuncelle(inp, idx) {
    try {
        if (!inp || !inp.dataset) return;
        const kod = String(inp.dataset.kod || '').trim();
        // Taslağı her zaman sakla (mobilde yenileme / odak kaybında silinmesin)
        if (kod) {
            const v = String(inp.value || '').trim();
            if (v === '') delete _sayimGirisler[kod];
            else _sayimGirisler[kod] = v;
            if (typeof debounce === 'function') debounce('sayimOturum', sayimOturumKaydet, 400);
            else sayimOturumKaydet();
        }
        const mevcut = sayimParseSayi(inp.dataset.mevcut);
        const mevcutN = Number.isFinite(mevcut) ? mevcut : 0;
        const sayilan = String(inp.value || '').trim() === '' ? null : sayimParseSayi(inp.value);
        const dolu = sayilan != null && Number.isFinite(sayilan);
        const fark = dolu ? Math.round((sayilan - mevcutN) * 100) / 100 : null;
        const farkYazi = fark == null ? '—' : (fark === 0 ? '0' : (fark > 0 ? '+' + fark : String(fark)));
        const farkMod = fark == null ? '' : (fark > 0 ? ' fark-artis' : fark < 0 ? ' fark-azalis' : '');

        const farkCell = idx != null ? document.getElementById('sayim-fark-' + idx) : null;
        if (farkCell) {
            farkCell.textContent = farkYazi;
            farkCell.className = 'sayim-td-fark' + farkMod;
        }
        const kart = typeof inp.closest === 'function' ? inp.closest('.sayim-kart') : null;
        if (kart) {
            kart.classList.toggle('sayim-kart--dolu', dolu);
            const badge = kart.querySelector('.sayim-kart-fark');
            if (badge) {
                badge.textContent = fark == null ? '' : farkYazi;
                badge.className = 'sayim-kart-fark' + farkMod;
            }
        }
        sayimInfoGuncelle();
    } catch (e) {
        console.error('stokSayimFarkGuncelle', e);
    }
}
window.stokSayimFarkGuncelle = stokSayimFarkGuncelle;

function sayimInfoGuncelle() {
    const info = document.getElementById('sayim-info');
    if (!info) return;
    const paket = sayimGirisPaketiniTopla();
    if (!paket.sayilanlar.length) {
        info.textContent = sayimMobilMi() ? 'Henüz sayı girilmedi' : '';
        return;
    }
    info.textContent = sayimMobilMi()
        ? `${paket.sayilanlar.length} sayıldı · ${paket.farklar.length} fark`
        : `${paket.sayilanlar.length} kalem sayıldı · ${paket.farklar.length} kalemde fark`;
}

function sayimGirisPaketiniTopla() {
    const allRows = sayimSatirlariOlustur();
    const byKod = {};
    allRows.forEach(r => { byKod[r.stok_kodu] = r; });
    const sayilanlar = [];
    const farklar = [];
    Object.keys(_sayimGirisler).forEach(kod => {
        if (sayimMobilMi() && !sayimKayitliMi(kod)) return;
        const raw = _sayimGirisler[kod];
        if (raw == null || String(raw).trim() === '') return;
        const sayilan = sayimParseSayi(raw);
        if (!Number.isFinite(sayilan)) return;
        const row = byKod[kod];
        if (!row) return;
        const mevcut = sayimYuvarla(row.mevcut, _sayimTip === 'MAMUL');
        const s = sayimYuvarla(sayilan, _sayimTip === 'MAMUL');
        const fark = sayimYuvarla(s - mevcut, _sayimTip === 'MAMUL');
        const rec = {
            stok_kodu: row.kayit_kodu || row.stok_kodu,
            kayit_kodu: row.kayit_kodu || row.stok_kodu,
            sayim_kod: row.stok_kodu,
            lot_no: row.lot_no || '',
            marka: row.marka || '',
            cins: row.cins || '',
            iplik_no: row.iplik_no || '',
            label: row.label || '',
            grup: row.grup || '',
            renk: row.renk || '',
            ebat: row.ebat || '',
            kumas_cinsi: row.kumas_cinsi || '',
            mevcut,
            sayilan: s,
            fark
        };
        sayilanlar.push(rec);
        if (fark !== 0) farklar.push(rec);
    });
    return { sayilanlar, farklar };
}

/* ---- Arşiv (yerel + sunucu; tarayıcı ve masaüstü aynı raporu görsün) ---- */

function sayimSb() {
    try {
        return (typeof sb !== 'undefined' && sb) ? sb : window.sb;
    } catch (e) {
        return null;
    }
}

function sayimArsivOku() {
    try {
        const raw = localStorage.getItem(SAYIM_ARSIV_LS);
        const arr = raw ? JSON.parse(raw) : [];
        return Array.isArray(arr) ? arr : [];
    } catch (e) {
        return [];
    }
}

function sayimArsivYaz(list) {
    try {
        localStorage.setItem(SAYIM_ARSIV_LS, JSON.stringify((list || []).slice(0, SAYIM_ARSIV_MAX)));
    } catch (e) {
        console.warn('sayım arşiv yazılamadı', e);
    }
}

function sayimArsivBirlestir(a, b) {
    const map = new Map();
    [...(b || []), ...(a || [])].forEach(r => {
        if (r && r.id) map.set(String(r.id), r);
    });
    return Array.from(map.values()).sort((x, y) => String(y.tarih || '').localeCompare(String(x.tarih || '')));
}

/* Yapı geçişi M3 (17.10.2026, plan bölüm M3; SQL supabase/yapi-adim/9-sayim-yazma): anahtar 'stok_sayim'
   - ESKI / KARSILASTIR: rapor eskisi gibi siparis_akis'e (STOK_SAYIM_RAPOR); KARSILASTIR'da arşiv iki yerden okunur,
     eski yerde olup yeni tabloda (stok_sayim) olmayan rapor fark defterine düşer.
   - YENI: rapor tek yazma kapısından (erp_sayim_yaz: kişi oturumdan, yetki veritabanında, aynı rapor tek kayıt);
     arşiv stok_sayim'dan. Fonksiyon kurulu değilse eski yazıma düşer (rapor kaybolmaz).
   Fark hareketleri (kumas_stok / iplik_stok) her durumda eskisi gibi (M5'e kalır). */
function sayimYapiDurum() {
    return typeof yapiModulDurum === 'function' ? yapiModulDurum('stok_sayim') : 'ESKI';
}

async function sayimArsivSunucuyaYaz(rapor) {
    const client = sayimSb();
    if (!client || !rapor?.id) return false;
    if (sayimYapiDurum() === 'YENI' && typeof yapiRpc === 'function') {
        const r = await yapiRpc('erp_sayim_yaz', { p_rapor: rapor }, ['siparis_akis']);
        if (r && r.ok) return true;
        if (!r || r.err !== 'kurulu_degil') {
            console.warn('sayım rapor (yazma kapısı):', r && r.err, (r && r.mesaj) || '');
            if (r && (r.err === 'yetki' || r.err === 'cakisma') && typeof erpToast === 'function') {
                erpToast(r.err === 'yetki' ? 'Sayım raporu sunucuya yazılamadı: stok sayım yetkiniz yok.'
                    : `Sayım raporu sunucuya yazılamadı: ${rapor.id} numarasında başka bir rapor var.`, 'error', 8000);
            }
            return false;
        }
    }
    const row = {
        siparis_id: 0,
        islem: SAYIM_AKIS_ISLEM,
        kalem_ad: String(rapor.id),
        miktar: Number(rapor.fark_adet) || 0,
        notlar: JSON.stringify(rapor)
    };
    try {
        let ins = await client.from('siparis_akis').insert([row]);
        if (ins.error && /siparis_id/i.test(String(ins.error.message || ''))) {
            const r2 = { siparis_id: 0, ...row };
            delete r2.siparis_id;
            ins = await client.from('siparis_akis').insert([r2]);
        }
        if (ins.error) {
            console.warn('sayım rapor sunucu:', ins.error.message);
            return false;
        }
        return true;
    } catch (e) {
        console.warn('sayım rapor sunucu:', e?.message || e);
        return false;
    }
}

/** M3 KARSILASTIR: eski yerden okunan raporlar yeni tabloda (stok_sayim) var mı, satır sayısı aynı mı. Tutmazsa fark
    defterine: anahtar 'stok_sayim|<rapor no>', eski = eski yerdeki satır sayısı, yeni = yeni tablodaki (yoksa 0).
    Ekrana dokunmaz; okuma başarısızsa sessizce geçer. */
async function sayimArsivKarsilastir(client, eskiler) {
    if (typeof yapiFarkBildir !== 'function' || !eskiler || !eskiler.length) return;
    try {
        const nolar = eskiler.map(r => String(r.id || '')).filter(Boolean);
        const res = await client.from('stok_sayim').select('rapor_no,satir_sayisi').in('rapor_no', nolar);
        if (res.error) return;
        const yeni = new Map((res.data || []).map(r => [String(r.rapor_no), Number(r.satir_sayisi) || 0]));
        eskiler.forEach(r => {
            const no = String(r.id || '');
            if (!no) return;
            const e = Array.isArray(r.satirlar) ? r.satirlar.length : 0;
            yapiFarkBildir('stok_sayim', 'stok_sayim|' + no, e, yeni.has(no) ? yeni.get(no) : 0,
                { ayrinti: { tip: r.tip || null, yeni_tabloda: yeni.has(no) } });
        });
    } catch (e) {}
}

async function sayimArsivSunucudanCek(opts = {}) {
    if (_sayimArsivCekiliyor) return sayimArsivOku();
    const client = sayimSb();
    const yerel = sayimArsivOku();
    if (!client) {
        _sayimArsivCekildi = true;
        return yerel;
    }
    _sayimArsivCekiliyor = true;
    try {
        const durum = sayimYapiDurum();
        const sure = (q, ad) => (typeof erpWithTimeout === 'function' ? erpWithTimeout(q, ad, 18000) : q);
        let sunucu;
        if (durum === 'YENI') {
            /* yeni tablo: raporun tam hâli veri'de, kişi oturumdan yazılmış */
            const res = await sure(client.from('stok_sayim').select('rapor_no,veri,kayit_tarihi,kisi')
                .order('kayit_tarihi', { ascending: false }).limit(SAYIM_ARSIV_MAX), 'sayim-arsiv');
            if (res.error) throw res.error;
            sunucu = (res.data || []).map(row => {
                const j = row.veri && typeof row.veri === 'object' ? { ...row.veri } : null;
                if (!j) return null;
                if (!j.id) j.id = row.rapor_no;
                if (!j.tarih) j.tarih = row.kayit_tarihi;
                if (row.kisi) j.kullanici = row.kisi;
                return j;
            }).filter(Boolean);
        } else {
            const res = await sure(client.from('siparis_akis')
                .select('kalem_ad,notlar,created_at,miktar')
                .eq('islem', SAYIM_AKIS_ISLEM)
                .order('created_at', { ascending: false })
                .limit(SAYIM_ARSIV_MAX), 'sayim-arsiv');
            if (res.error) throw res.error;
            sunucu = (res.data || []).map(row => {
                try {
                    const j = JSON.parse(row.notlar || '');
                    if (!j || typeof j !== 'object') return null;
                    if (!j.id) j.id = row.kalem_ad;
                    if (!j.tarih) j.tarih = row.created_at;
                    return j;
                } catch (e) {
                    return null;
                }
            }).filter(Boolean);
            if (durum === 'KARSILASTIR') await sayimArsivKarsilastir(client, sunucu);
        }
        const birlesik = sayimArsivBirlestir(yerel, sunucu).slice(0, SAYIM_ARSIV_MAX);
        sayimArsivYaz(birlesik);
        const sunucuIds = new Set(sunucu.map(r => String(r.id)));
        for (const r of yerel) {
            if (r?.id && !sunucuIds.has(String(r.id))) await sayimArsivSunucuyaYaz(r);
        }
        _sayimArsivCekildi = true;
        if (opts.render && (_sayimEkran === 'RAPOR' || _sayimEkran === 'ARSIV')) renderStokSayim();
        return birlesik;
    } catch (e) {
        console.warn('sayım arşiv çekilemedi', e?.message || e);
        _sayimArsivCekildi = true;
        return yerel;
    } finally {
        _sayimArsivCekiliyor = false;
    }
}

function sayimRaporNo() {
    const d = new Date();
    const p = n => String(n).padStart(2, '0');
    return 'SY-' + d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds());
}

function sayimRaporKaydet(rapor) {
    const list = sayimArsivOku();
    list.unshift(rapor);
    sayimArsivYaz(list);
}

function sayimGrupOzeti(satirlar) {
    const map = {};
    (satirlar || []).forEach(s => {
        const g = String(s.grup || '').trim() || 'Diğer';
        if (!map[g]) map[g] = { grup: g, kalem: 0, eski: 0, sayilan: 0, fark: 0 };
        map[g].kalem++;
        map[g].eski += Number(s.mevcut) || 0;
        map[g].sayilan += Number(s.sayilan) || 0;
        map[g].fark += Number(s.fark) || 0;
    });
    return Object.values(map).sort((a, b) => Math.abs(b.sayilan) - Math.abs(a.sayilan));
}

function sayimCanliGrupOzeti(tip) {
    const onceki = _sayimTip;
    _sayimTip = tip || _sayimTip;
    let rows = [];
    try { rows = sayimSatirlariOlustur(); } catch (e) { rows = []; }
    _sayimTip = onceki;
    const map = {};
    rows.forEach(r => {
        const g = String(r.grup || '').trim() || 'Diğer';
        if (!map[g]) map[g] = { grup: g, kalem: 0, stok: 0 };
        map[g].kalem++;
        map[g].stok += Number(r.mevcut) || 0;
    });
    return Object.values(map).sort((a, b) => Math.abs(b.stok) - Math.abs(a.stok));
}

function sayimRaporBul(id) {
    return sayimArsivOku().find(r => String(r.id) === String(id)) || null;
}

function stokSayimRaporAc(id) {
    _sayimAcikRaporId = id;
    _sayimEkran = 'RAPOR';
    renderStokSayim();
}
window.stokSayimRaporAc = stokSayimRaporAc;

function sayimRaporEkranHtml() {
    const arsiv = sayimArsivOku();
    const rapor = sayimRaporBul(_sayimAcikRaporId) || arsiv[0] || null;
    if (rapor && !_sayimAcikRaporId) _sayimAcikRaporId = rapor.id;

    const secHtml = arsiv.length
        ? `<select class="sayim-rapor-sec" onchange="stokSayimRaporAc(this.value)">
            ${arsiv.map(x => `<option value="${sayimEsc(x.id)}"${rapor && x.id === rapor.id ? ' selected' : ''}>${sayimEsc((x.tarih ? new Date(x.tarih).toLocaleString('tr-TR') : x.id) + ' · ' + sayimTipEtiket(x.tip) + ' · ' + x.id)}</option>`).join('')}
           </select>`
        : '';

    const govde = rapor ? sayimRaporDetayGovdeHtml(rapor) : sayimRaporBosHtml();

    return `<div class="sayim-shell${sayimMobilMi() ? ' sayim-shell--mobil' : ''} sayim-shell--rapor">
        <div class="sayim-sticky">
        <div class="sayim-header">
            ${sayimMobilMi() ? '' : '<h3 class="sayim-baslik">Stok Sayım</h3>'}
            ${sayimUstSekmeHtml()}
        </div>
        <div class="sayim-rapor-arac">${secHtml}
            ${rapor && !sayimMobilMi() ? `<button type="button" class="sayim-kaydet-btn" onclick="stokSayimRaporYazdir()">Yazdır</button>` : ''}
        </div>
        </div>
        <div id="sayim-rapor-kagit">${govde}</div>
        ${rapor && sayimMobilMi() ? `<div class="sayim-actions"><button type="button" class="sayim-kaydet-btn" onclick="stokSayimRaporYazdir()">Yazdır</button></div>` : ''}
    </div>`;
}

function sayimRaporBosHtml() {
    const canli = sayimCanliGrupOzeti(_sayimTip);
    const birim = sayimBirim();
    const grupKart = canli.length
        ? canli.map(g => `<div class="sayim-grup-kart">
            <div class="sayim-grup-ad">${sayimEsc(g.grup)}</div>
            <div class="sayim-grup-miktar">${sayimSayiYazi(g.stok, birim)}</div>
            <div class="sayim-grup-alt">${g.kalem} ürün</div>
        </div>`).join('')
        : `<div class="sayim-bos">Bu depoda grup özeti yok.</div>`;
    return `<div class="sayim-bos-kutu">${_sayimArsivCekiliyor && !_sayimArsivCekildi
        ? 'Kayıtlı sayım raporları sunucudan yükleniyor…'
        : 'Henüz kayıtlı sayım raporu yok. İplik / kumaş / mamülde sayımı kaydedince tarih, ürün farkları ve grup stokları burada durur.'}</div>
        <h4 class="sayim-bolum-baslik">Şu anki stok — ${sayimEsc(sayimTipEtiket(_sayimTip))}</h4>
        <div class="sayim-grup-grid">${grupKart}</div>`;
}

function sayimRaporDetayGovdeHtml(r) {
    const birim = r.birim || (r.tip === 'MAMUL' ? 'ad' : r.tip === 'KUMAS' ? 'mt' : 'kg');
    const satirlar = r.satirlar || [];
    const farklar = satirlar.filter(s => Number(s.fark) !== 0).sort((a, b) => Math.abs(b.fark) - Math.abs(a.fark));
    const artis = satirlar.reduce((a, s) => a + Math.max(0, Number(s.fark) || 0), 0);
    const eksilis = satirlar.reduce((a, s) => a + Math.min(0, Number(s.fark) || 0), 0);
    const yeniStok = satirlar.reduce((a, s) => a + (Number(s.sayilan) || 0), 0);
    const eskiStok = satirlar.reduce((a, s) => a + (Number(s.mevcut) || 0), 0);
    const tarih = r.tarih ? new Date(r.tarih).toLocaleString('tr-TR') : '—';
    const gruplar = sayimGrupOzeti(satirlar);
    const canliGrup = sayimCanliGrupOzeti(r.tip);

    const kpi = [
        { lbl: 'Sayım tarihi', val: tarih, alt: r.kullanici || '' },
        { lbl: 'Depo', val: sayimTipEtiket(r.tip), alt: r.id },
        { lbl: 'Sayılan kalem', val: String(satirlar.length), alt: (r.fark_adet || farklar.length) + ' kalemde fark' },
        { lbl: 'Yeni stok', val: sayimSayiYazi(yeniStok, birim), alt: 'Eski ' + sayimSayiYazi(eskiStok, birim) },
        { lbl: 'Fazla çıkan', val: '+' + sayimSayiYazi(artis, birim), cls: 'is-plus' },
        { lbl: 'Eksik çıkan', val: sayimSayiYazi(eksilis, birim), cls: 'is-minus' }
    ].map(k => `<div class="sayim-kpi${k.cls ? ' ' + k.cls : ''}">
        <div class="sayim-kpi-lbl">${k.lbl}</div>
        <div class="sayim-kpi-val">${sayimEsc(k.val)}</div>
        ${k.alt ? `<div class="sayim-kpi-alt">${sayimEsc(k.alt)}</div>` : ''}
    </div>`).join('');

    const grupKart = gruplar.length
        ? gruplar.map(g => {
            const f = Number(g.fark) || 0;
            const fCls = f > 0 ? 'fark-artis' : f < 0 ? 'fark-azalis' : '';
            return `<div class="sayim-grup-kart">
                <div class="sayim-grup-ad">${sayimEsc(g.grup)}</div>
                <div class="sayim-grup-miktar">${sayimSayiYazi(g.sayilan, birim)}</div>
                <div class="sayim-grup-alt">${g.kalem} ürün · fark <span class="${fCls}">${f > 0 ? '+' : ''}${sayimSayiYazi(f, birim)}</span></div>
            </div>`;
        }).join('')
        : `<div class="sayim-bos">Grup bilgisi yok</div>`;

    const canliKart = canliGrup.length
        ? canliGrup.map(g => `<div class="sayim-grup-kart sayim-grup-kart--canli">
            <div class="sayim-grup-ad">${sayimEsc(g.grup)}</div>
            <div class="sayim-grup-miktar">${sayimSayiYazi(g.stok, birim)}</div>
            <div class="sayim-grup-alt">${g.kalem} ürün · güncel stok</div>
        </div>`).join('')
        : '';

    const farkListe = farklar.length
        ? (sayimMobilMi()
            ? farklar.map(s => {
                const f = Number(s.fark) || 0;
                const cls = f > 0 ? ' fark-artis' : ' fark-azalis';
                const ekstra = [
                    s.lot_no && s.lot_no !== 'LOTSUZ' ? ('Lot ' + s.lot_no) : '',
                    s.renk && s.renk !== '—' ? s.renk : '',
                    s.ebat && s.ebat !== '—' ? s.ebat : ''
                ].filter(Boolean).join(' · ');
                return `<article class="sayim-kart">
                    <div class="sayim-kart-ust">
                        <div class="sayim-kart-ad">${sayimEsc(s.label)}</div>
                        <span class="sayim-kart-fark${cls}">${f > 0 ? '+' : ''}${sayimSayiYazi(f, birim)}</span>
                    </div>
                    <div class="sayim-kart-kod">${sayimEsc(s.stok_kodu)}${s.grup ? ' · ' + sayimEsc(s.grup) : ''}${ekstra ? ' · ' + sayimEsc(ekstra) : ''}</div>
                    <div class="sayim-kart-alt"><span>eski ${sayimSayiYazi(s.mevcut, birim)}</span><span>sayılan ${sayimSayiYazi(s.sayilan, birim)}</span></div>
                </article>`;
            }).join('')
            : `<div class="ms-table-wrap"><table class="ms-table sayim-tablo">
            <thead><tr><th>Grup</th><th>Stok kodu</th><th>Ürün</th><th class="num">Eski</th><th class="num">Sayılan</th><th class="num">Fark</th></tr></thead>
            <tbody>${farklar.map(s => {
                const f = Number(s.fark) || 0;
                const cls = f > 0 ? ' fark-artis' : ' fark-azalis';
                const ekstra = [
                    s.lot_no && s.lot_no !== 'LOTSUZ' ? ('Lot ' + s.lot_no) : '',
                    s.renk && s.renk !== '—' ? s.renk : '',
                    s.ebat && s.ebat !== '—' ? s.ebat : ''
                ].filter(Boolean).join(' · ');
                return `<tr>
                <td>${sayimEsc(s.grup || '—')}</td>
                <td class="ms-kod">${sayimEsc(s.stok_kodu)}</td>
                <td>${sayimEsc(s.label)}${ekstra ? ` <span class="sayim-mini">${sayimEsc(ekstra)}</span>` : ''}</td>
                <td class="num">${sayimSayiYazi(s.mevcut, birim)}</td>
                <td class="num">${sayimSayiYazi(s.sayilan, birim)}</td>
                <td class="num sayim-td-fark${cls}">${f > 0 ? '+' : ''}${sayimSayiYazi(f, birim)}</td>
            </tr>`;
            }).join('')}</tbody></table></div>`)
        : `<div class="sayim-bos">Bu sayımda stok farkı çıkmadı</div>`;

    const tumListe = sayimMobilMi()
        ? `<details class="sayim-tum-liste"><summary>Tüm sayılan kalemler (${satirlar.length})</summary>
            ${satirlar.map(s => {
                const f = Number(s.fark) || 0;
                const cls = f > 0 ? ' fark-artis' : f < 0 ? ' fark-azalis' : '';
                return `<article class="sayim-kart">
                    <div class="sayim-kart-ust">
                        <div class="sayim-kart-ad">${sayimEsc(s.label)}</div>
                        <span class="sayim-kart-fark${cls}">${f === 0 ? '0' : ((f > 0 ? '+' : '') + sayimSayiYazi(f, birim))}</span>
                    </div>
                    <div class="sayim-kart-kod">${sayimEsc(s.stok_kodu)}</div>
                    <div class="sayim-kart-alt"><span>eski ${sayimSayiYazi(s.mevcut, birim)}</span><span>sayılan ${sayimSayiYazi(s.sayilan, birim)}</span></div>
                </article>`;
            }).join('') || '<div class="sayim-bos">Satır yok</div>'}
           </details>`
        : `<details class="sayim-tum-liste">
            <summary>Tüm sayılan kalemler (${satirlar.length})</summary>
            <div class="ms-table-wrap"><table class="ms-table sayim-tablo">
                <thead><tr><th>Grup</th><th>Stok kodu</th><th>Ürün</th><th class="num">Eski</th><th class="num">Sayılan</th><th class="num">Fark</th></tr></thead>
                <tbody>${satirlar.map(s => {
                    const f = Number(s.fark) || 0;
                    const cls = f > 0 ? ' fark-artis' : f < 0 ? ' fark-azalis' : '';
                    return `<tr>
            <td>${sayimEsc(s.grup || '—')}</td>
            <td class="ms-kod">${sayimEsc(s.stok_kodu)}</td>
            <td>${sayimEsc(s.label)}</td>
            <td class="num">${sayimSayiYazi(s.mevcut, birim)}</td>
            <td class="num">${sayimSayiYazi(s.sayilan, birim)}</td>
            <td class="num sayim-td-fark${cls}">${f === 0 ? '0' : ((f > 0 ? '+' : '') + sayimSayiYazi(f, birim))}</td>
        </tr>`;
                }).join('') || `<tr><td colspan="6" style="text-align:center;padding:18px;color:#888">Satır yok</td></tr>`}</tbody>
            </table></div>
        </details>`;

    return `<div class="sayim-rapor-kagit">
        <div class="sayim-kpi-grid">${kpi}</div>
        <h4 class="sayim-bolum-baslik">Ürün grubu — sayım sonrası stok</h4>
        <div class="sayim-grup-grid">${grupKart}</div>
        ${canliKart ? `<h4 class="sayim-bolum-baslik">Ürün grubu — şu anki güncel stok</h4><div class="sayim-grup-grid">${canliKart}</div>` : ''}
        <h4 class="sayim-bolum-baslik">Fark çıkan ürünler</h4>
        ${farkListe}
        ${tumListe}
    </div>`;
}

function stokSayimRaporYazdir() {
    const el = document.getElementById('sayim-rapor-kagit');
    if (!el) return;
    const w = window.open('', '_blank', 'noopener,width=900,height=700');
    if (!w) { erpToast('Yazdırma penceresi açılamadı', 'warn'); return; }
    w.document.write(`<!doctype html><html><head><title>Stok sayım raporu</title>
        <style>
            body { font-family: sans-serif; color: #111; padding: 16px; }
            h1 { font-size: 18px; }
            table { width: 100%; border-collapse: collapse; font-size: 12px; }
            th, td { border: 1px solid #ccc; padding: 4px 8px; text-align: left; }
            th.num, td.num { text-align: right; }
            .fark-artis { color: #166534; } .fark-azalis { color: #991b1b; }
        </style></head><body>${el.innerHTML}</body></html>`);
    w.document.close();
    w.focus();
    w.print();
}
window.stokSayimRaporYazdir = stokSayimRaporYazdir;

/* ---- Kayıt: fark hareketi + rapor ---- */

function sayimHareketPayload(f) {
    const isGiris = f.fark > 0;
    const user = sayimKullanici();
    const notlar = `[SAYIM] ${f.kayit_kodu || f.stok_kodu}${f.lot_no && f.lot_no !== 'LOTSUZ' ? ' lot ' + f.lot_no : ''} · eski ${f.mevcut} · sayılan ${f.sayilan} · fark ${f.fark > 0 ? '+' : ''}${f.fark}`;
    const kutup = (dataCache.kumas_kutuphanesi || []).find(k =>
        String(k.desen_kodu || k.stok_kodu || '').trim() === String(f.kayit_kodu || f.stok_kodu)) || {};
    const base = {
        stok_kodu: f.kayit_kodu || f.stok_kodu,
        islem_turu: isGiris ? 'GİRİŞ' : 'ÇIKIŞ',
        notlar,
        updated_by: user
    };
    if (_sayimTip === 'IPLIK') {
        const kod = f.kayit_kodu || f.stok_kodu;
        const ipKart = typeof iplikKartlariListe === 'function'
            ? iplikKartlariListe().find(k => k.stok_kodu === kod) : null;
        /* Listenin yer tutucuları (BİLİNMEYEN, ---, LOTSUZ) veritabanına yazılmaz. Lotsuz sayılan
           satır lotsuz kalır — kartın lot numarası yazılırsa fark başka bir lota düşer. */
        const gercek = (v, yerTutucu) => (v && v !== yerTutucu ? v : '');
        return {
            ...base,
            stok_kodu: kod,
            iplik_no: gercek(f.iplik_no, 'BİLİNMEYEN') || ipKart?.iplik_no || '',
            marka: f.marka || ipKart?.marka || '',
            cins: gercek(f.cins, '---') || ipKart?.cins || '',
            lot_no: gercek(f.lot_no, 'LOTSUZ'),
            miktar_kg: isGiris ? Math.abs(f.fark) : -Math.abs(f.fark),
            /* Gerçek iplik depo hareketleriyle aynı kaynak — mobil bakiye 'IPLIK' kaynağını saymaz */
            kaynak_birim: 'DEPO_HAREKET_IPLIK'
        };
    }
    if (_sayimTip === 'MAMUL') {
        return {
            ...base,
            kumas_cinsi: kutup.kumas_cinsi || kutup.urun_adi || '',
            lot_no: kutup.lot_no || '',
            marka: kutup.firma || '',
            renk: kutup.renk || '',
            cuval_sayisi: isGiris ? Math.abs(Math.round(f.fark)) : -Math.abs(Math.round(f.fark)),
            miktar_kg: 0,
            miktar_mt: 0,
            kaynak_birim: 'DEPO_HAREKET_MAMUL_DEPO'
        };
    }
    return {
        ...base,
        kumas_cinsi: kutup.kumas_cinsi || kutup.urun_adi || '',
        lot_no: kutup.lot_no || '',
        marka: kutup.firma || '',
        renk: kutup.renk || '',
        miktar_mt: isGiris ? Math.abs(f.fark) : -Math.abs(f.fark),
        miktar_kg: 0,
        cuval_sayisi: 0,
        kaynak_birim: 'DEPO_HAREKET_KUMAS'
    };
}

async function sayimHareketleriYaz(table, payloads, onIlerleme) {
    const chunks = [];
    for (let i = 0; i < payloads.length; i += 40) chunks.push(payloads.slice(i, i + 40));
    const inserted = [];
    let done = 0;
    for (const chunk of chunks) {
        let insertPayload = chunk.map(x => ({ ...x }));
        /* M5b karşılaştırma: sayım düzeltmesi kapıya deneme (yalnız kumaş / mamül deposu, anahtar 'depo' KARSILASTIR; yazım değişmez) */
        if (table === 'kumas_stok') { try { if (typeof yapiDepoDeneBekle === 'function') await yapiDepoDeneBekle('STOK_SAYIM', insertPayload); } catch (e) {} }
        /* M8b karşılaştırma: iplik sayım düzeltmesi kapıya deneme (yalnız anahtar 'iplik' KARSILASTIR; yazım değişmez) */
        if (table === 'iplik_stok') { try { if (typeof yapiIplikDeneBekle === 'function') await yapiIplikDeneBekle('STOK_SAYIM', yapiIplikEkle(insertPayload)); } catch (e) {} }
        const triedCols = new Set();
        let ok = false;
        /* M8c: anahtar 'iplik' YENI'de iplik sayım hareketleri tek iplik kapısından (parça tek işlemde; kişi oturumdan) */
        if (table === 'iplik_stok' && typeof yapiIplikYeniMi === 'function' && yapiIplikYeniMi()) {
            const k = await yapiIplikYaz('STOK_SAYIM', yapiIplikEkle(insertPayload));
            if (k.ok) {
                const { data: geri } = await sb.from(table).select('id,stok_kodu,created_at,notlar').in('id', k.idler);
                inserted.push(...(geri || []));
                sayimCacheHareketEkle(table, chunk, geri || []);
                ok = true;
            } else if (!k.kapiYok) throw new Error(k.iptal ? 'Sayım hareketleri yazılmadı (vazgeçildi)' : k.hata);
        }
        for (let deneme = 0; deneme < 12 && !ok; deneme++) {
            /* Geri okunan kolonlar iki tabloda da bulunmalı: iplik_stok'ta miktar_mt yok ve
               istendiğinde kayıt tümden reddediliyordu (column iplik_stok.miktar_mt does not exist). */
            const q = sb.from(table).insert(insertPayload).select('id,stok_kodu,created_at,notlar');
            let ins;
            try {
                ins = typeof erpWithTimeout === 'function'
                    ? await erpWithTimeout(q, 'sayim-kayit', 22000)
                    : await q;
            } catch (e) {
                throw e;
            }
            if (!ins.error) {
                inserted.push(...(ins.data || []));
                /* Sonraki parça hata verirse yazılanlar bakiyede görünsün — tekrar denemede
                   farkları yeniden hesaplanır ve aynı düzeltme ikinci kez yazılmaz. */
                sayimCacheHareketEkle(table, chunk, ins.data || []);
                ok = true;
                break;
            }
            const msg = String(ins.error?.message || '');
            const m = msg.match(/Could not find the '([^']+)' column/i);
            const missingCol = m?.[1];
            if (!missingCol || triedCols.has(missingCol)) throw ins.error;
            triedCols.add(missingCol);
            insertPayload = insertPayload.map(row => {
                const r = { ...row };
                delete r[missingCol];
                return r;
            });
        }
        if (!ok) throw new Error('Sayım hareketleri yazılamadı');
        done += chunk.length;
        if (typeof onIlerleme === 'function') onIlerleme(done, payloads.length);
    }
    return inserted;
}

function sayimCacheHareketEkle(table, payloads, inserted) {
    if (!dataCache[table]) dataCache[table] = [];
    /* Aynı iplik kodunun birden çok lotu sayılabilir: satır kod + not ile eşlenir,
       yalnız koda göre eşlenince hepsi aynı id'yi alıyordu. */
    const anahtar = (r) => String(r.stok_kodu) + '\n' + String(r.notlar || '');
    const kuyruk = {};
    (inserted || []).forEach(r => {
        if (r?.stok_kodu) (kuyruk[anahtar(r)] = kuyruk[anahtar(r)] || []).push(r);
    });
    const now = new Date().toISOString();
    payloads.forEach(p => {
        const db = (kuyruk[anahtar(p)] || []).shift() || {};
        dataCache[table].unshift({
            ...p,
            id: db.id || p.id,
            created_at: db.created_at || now
        });
    });
}

/* Kayıttan önce bakiye sunucudan tazelenir: sayım ekranı açıkken otomatik yenileme yok; sayım
   sürerken başka kullanıcının girdiği hareket bayat "mevcut" ile yanlış fark yazdırırdı. */
async function sayimBakiyeTazele() {
    if (typeof syncAllData !== 'function') return;
    const tablolar = _sayimTip === 'IPLIK' ? ['iplik_stok', 'kumas_kutuphanesi'] : ['kumas_stok', 'kumas_kutuphanesi'];
    /* Süren bir senkron varsa syncAllData isteği sıraya alıp hemen döner — önce onun bitmesi beklenir. */
    for (let i = 0; i < 60 && typeof _syncAllDataBusy !== 'undefined' && _syncAllDataBusy; i++) {
        await new Promise(r => setTimeout(r, 250));
    }
    await syncAllData(false, { silent: true, tables: tablolar });
}

async function stokSayimKaydet() {
    if (_sayimKaydediliyor) return;
    if (_sayimDurum === 'KAPALI') {
        erpToast('Önce sayımı başlatın.', 'info');
        return;
    }
    {
        _sayimKaydediliyor = true;
        const b = document.getElementById('sayim-kaydet-btn');
        if (b) { b.disabled = true; b.textContent = 'Güncel stok okunuyor…'; }
        try {
            await sayimBakiyeTazele();
        } catch (e) {
            console.warn('sayım bakiye tazeleme', e?.message || e);
        } finally {
            _sayimKaydediliyor = false;
            if (b) { b.disabled = false; b.textContent = 'Sayım tamamlandı'; }
        }
        if (typeof sayimListeYenile === 'function') sayimListeYenile();
    }
    const paket = sayimGirisPaketiniTopla();
    if (!paket.sayilanlar.length) {
        erpToast('Sayılan adet girilmedi. Doldurduğunuz satırlar yeni stok olur.', 'info');
        return;
    }
    const farkN = paket.farklar.length;
    const onayMsg = farkN
        ? `${paket.sayilanlar.length} kalem sayıldı. ${farkN} kalemde stok ${paket.farklar.filter(x => x.fark > 0).length ? 'artacak / ' : ''}düzeltilecek ve tek sayım raporu oluşturulacak. Devam edilsin mi?`
        : `${paket.sayilanlar.length} kalem sayıldı, fark yok. Tek sayım raporu oluşturulsun mu?`;
    const ok = typeof erpAskConfirm === 'function' ? await erpAskConfirm(onayMsg) : confirm(onayMsg);
    if (!ok) return;

    _sayimKaydediliyor = true;
    const btn = document.getElementById('sayim-kaydet-btn');
    const btnYazi = (s) => { if (btn) { btn.disabled = true; btn.textContent = s; } };
    btnYazi('Kaydediliyor…');

    const rapor = {
        id: sayimRaporNo(),
        tarih: new Date().toISOString(),
        tip: _sayimTip,
        birim: sayimBirim(),
        kullanici: sayimKullanici(),
        satirlar: paket.sayilanlar,
        fark_adet: farkN
    };

    const table = _sayimTip === 'IPLIK' ? 'iplik_stok' : 'kumas_stok';
    let yazilan = 0;
    try {
        if (farkN) {
            const payloads = paket.farklar.map(sayimHareketPayload);
            await sayimHareketleriYaz(table, payloads, (a, b) => { yazilan = a; btnYazi(`Kaydediliyor ${a}/${b}…`); });
            if (typeof erpSyncTablesBackground === 'function') erpSyncTablesBackground([table]);
        }
        sayimRaporKaydet(rapor);
        btnYazi('Rapor senkron…');
        await sayimArsivSunucuyaYaz(rapor);
        _sayimArsivCekildi = true;
        Object.keys(_sayimGirisler).forEach(k => { delete _sayimGirisler[k]; });
        _sayimParcalar = {};
        _sayimKayitli = {};
        sayimOturumTemizle();
        erpToast(farkN
            ? `Sayım tamamlandı. ${farkN} kalemde stok güncellendi. Rapor ${rapor.id} arşivlendi.`
            : `Sayım tamamlandı. Rapor ${rapor.id} arşivlendi. Stok değişmedi.`, 'success', 6000);
        _sayimAcikRaporId = rapor.id;
        _sayimEkran = 'SAYIM';
        renderStokSayim();
    } catch (e) {
        const msg = e && e.message ? e.message : String(e);
        erpToast(yazilan
            ? `Sayım yarım kaldı: ${yazilan}/${farkN} kalemin farkı stoğa yazıldı. Tekrar "Sayım tamamlandı"ya basınca yalnız kalanlar yazılır. Hata: ${msg}`
            : 'Sayım kaydı tamamlanamadı: ' + msg, 'error', 12000);
        /* Zaman aşımında sunucu yazmış olabilir — tekrar denemeden önce bakiye sunucudan tazelenir */
        if (farkN && typeof erpSyncTablesBackground === 'function') erpSyncTablesBackground([table]);
        console.error('stokSayimKaydet', e);
    } finally {
        _sayimKaydediliyor = false;
        if (btn) { btn.disabled = false; btn.textContent = 'Sayım tamamlandı'; }
    }
}
window.stokSayimKaydet = stokSayimKaydet;
window.stokSayimSayiYaz = stokSayimSayiYaz;
window.stokSayimSayiEkle = stokSayimSayiEkle;
window.sayimMobilSayilari = sayimMobilSayilari;
window.renderStokSayim = renderStokSayim;
