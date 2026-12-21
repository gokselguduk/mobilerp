/**
 * Simteks ERP — Supabase istemci yapılandırması
 *
 * Kurulum: Bu dosyayı kopyalayıp "erp-config.js" adıyla kaydedin ve değerleri doldurun.
 * Supabase Dashboard → Project Settings → API: Project URL + anon public key
 *
 * Güvenlik: "anon" anahtarı tarayıcıda görünür; bu Supabase’te normaldir.
 * Asıl güvenlik için erp_auth.sql + RLS + ağ kısıtlaması birlikte kullanılmalıdır.
 */
window.__ERP_SUPABASE = {
    url: 'https://xmrdoxypncgrqxuvpgxu.supabase.co',
    anonKey: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InhtcmRveHlwbmNncnF4dXZwZ3h1Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTc4MzM0OTksImV4cCI6MjExMzQwOTQ5OX0.Odst7TsfXWfRL4GaDa90BcMIAnMSYJMsMBCAhGuKXMM',
    // Sadece lokal geliştirme için true yapın (yalnız localhost'ta login bypass açılır).
    allowLocalBypass: false,
    /** Konfeksiyon menüsü: 'simteks' | 'fason' | 'both' (both iken yan menüde profil seçici) */
    konfPanel: 'both'
};
