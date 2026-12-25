/* ============================================================================
   LEO FIT · 真人寫實高定衣櫥數據庫 (21 套 100% 真人實拍感造型 · 84+ 色調變化)
   嚴格基於本尊三視圖相片生成與精準去背對齊，零卡通感
   ============================================================================ */
'use strict';

window.LEO_WARDROBE = (() => {
  const CATEGORIES = [
    { id: 'all',       label: '全部衣櫥', icon: '✦' },
    { id: 'suits',     label: '西裝專區', icon: '👔' },
    { id: 'denim',     label: '牛仔丹寧', icon: '👖' },
    { id: 'outerwear', label: '潮流大衣', icon: '🧥' },
    { id: 'casual',    label: '日常休閒', icon: '👕' },
  ];

  function makeTones(baseName, baseDot, extras) {
    return [
      { name: baseName, dot: baseDot, filter: 'none' },
      ...extras,
    ];
  }

  const ITEMS = [
    // =========================================================================
    // 👔 西裝專區 (8 套：含本尊原圖深炭灰雙排扣西裝)
    // =========================================================================
    {
      id: 'suit_real_charcoal',
      name: '本尊原裝炭灰雙排西裝',
      subtitle: '三視圖原圖 · 雙排六粒扣深炭灰套裝',
      category: 'suits',
      price: 6880,
      badge: '本尊原圖',
      modelImg: '/assets/outfits/suit_real_charcoal.webp',
      cardImg: '/assets/outfits/suit_real_charcoal_card.webp',
      swatches: makeTones('原裝深炭灰', '#2f333a', [
        { name: '冷調曜石黑', dot: '#1a1c21', filter: 'brightness(0.76) contrast(1.16) saturate(0.6)' },
        { name: '深邃海軍藍', dot: '#23314a', filter: 'hue-rotate(190deg) saturate(1.35) brightness(0.92)' },
        { name: '暖咖槍灰', dot: '#4d4640', filter: 'sepia(0.32) brightness(0.96) contrast(1.06)' },
      ]),
    },
    {
      id: 'suit_wallstreet_db',
      name: '華爾街雙排扣條紋西裝',
      subtitle: '藏青細條紋 · 寬戧駁領＋酒紅領帶袋巾',
      category: 'suits',
      price: 8980,
      badge: '取引戰袍',
      modelImg: '/assets/outfits/suit_wallstreet_db.webp',
      cardImg: '/assets/outfits/suit_wallstreet_db_card.webp',
      swatches: makeTones('藏青細條紋', '#1d2b45', [
        { name: '炭灰白條紋', dot: '#343840', filter: 'saturate(0.18) brightness(0.96) contrast(1.1)' },
        { name: '墨黑商務', dot: '#17191f', filter: 'saturate(0.12) brightness(0.74) contrast(1.22)' },
        { name: '復古深棕紋', dot: '#42332a', filter: 'hue-rotate(165deg) sepia(0.35) brightness(0.92)' },
      ]),
    },
    {
      id: 'suit_oldmoney_linen',
      name: '意式老錢風亞麻西裝',
      subtitle: '燕麥米白亞麻 · 淺藍牛津紡＋麂皮樂福',
      category: 'suits',
      price: 5680,
      modelImg: '/assets/outfits/suit_oldmoney_linen.webp',
      cardImg: '/assets/outfits/suit_oldmoney_linen_card.webp',
      swatches: makeTones('燕麥米白', '#dfd4c1', [
        { name: '沙丘暖卡其', dot: '#c2ae8f', filter: 'sepia(0.28) brightness(0.93) contrast(1.06)' },
        { name: '淺霧冷灰', dot: '#b2b6bd', filter: 'saturate(0.22) brightness(0.97) contrast(1.05)' },
        { name: '地中海鼠尾草', dot: '#8d9882', filter: 'hue-rotate(42deg) saturate(1.1) brightness(0.9)' },
      ]),
    },
    {
      id: 'suit_british_tweed',
      name: '英倫千鳥格粗花呢三件套',
      subtitle: '含馬甲背心 · 棕色針織領帶＋雕花牛津',
      category: 'suits',
      price: 6980,
      modelImg: '/assets/outfits/suit_british_tweed.webp',
      cardImg: '/assets/outfits/suit_british_tweed_card.webp',
      swatches: makeTones('暖咖千鳥格', '#7a5c44', [
        { name: '蘇格蘭深灰呢', dot: '#4f5259', filter: 'saturate(0.15) brightness(0.92) contrast(1.1)' },
        { name: '常春藤橄欖呢', dot: '#4b5944', filter: 'hue-rotate(55deg) saturate(0.85) brightness(0.9)' },
        { name: '焦糖復古棕', dot: '#8c5f3c', filter: 'saturate(1.28) brightness(0.96) contrast(1.06)' },
      ]),
    },
    {
      id: 'suit_blacktie_tuxedo',
      name: '晚宴緞面青果領塔士多',
      subtitle: 'Black Tie · 純黑絲緞青果領＋黑領結',
      category: 'suits',
      price: 10800,
      modelImg: '/assets/outfits/suit_blacktie_tuxedo.webp',
      cardImg: '/assets/outfits/suit_blacktie_tuxedo_card.webp',
      swatches: makeTones('午夜純黑緞', '#15171c', [
        { name: '深邃石墨灰', dot: '#2e3138', filter: 'brightness(1.22) contrast(0.98)' },
        { name: '寶石午夜藍', dot: '#1a2844', filter: 'hue-rotate(190deg) saturate(1.4) brightness(1.08)' },
        { name: '極致墨黑', dot: '#0b0c0f', filter: 'brightness(0.82) contrast(1.2)' },
      ]),
    },
    {
      id: 'suit_korean_oversize',
      name: '韓系落肩霧霾藍西裝',
      subtitle: '鬆弛寬肩廓形 · 奶油高領＋垂感灰闊腿褲',
      category: 'suits',
      price: 3280,
      modelImg: '/assets/outfits/suit_korean_oversize.webp',
      cardImg: '/assets/outfits/suit_korean_oversize_card.webp',
      swatches: makeTones('高級霧霾藍', '#607891', [
        { name: '極簡冷調灰', dot: '#737780', filter: 'saturate(0.16) brightness(0.96) contrast(1.06)' },
        { name: '莫蘭迪灰綠', dot: '#62786c', filter: 'hue-rotate(-45deg) saturate(0.95) brightness(0.95)' },
        { name: '深海藍灰', dot: '#394b63', filter: 'brightness(0.78) contrast(1.14) saturate(1.1)' },
      ]),
    },
    {
      id: 'suit_velvet_emerald',
      name: '摩登雅痞祖母綠絲絨西裝',
      subtitle: '絲絨光澤窄戧領 · 黑色高領打底＋樂福',
      category: 'suits',
      price: 5980,
      modelImg: '/assets/outfits/suit_velvet_emerald.webp',
      cardImg: '/assets/outfits/suit_velvet_emerald_card.webp',
      swatches: makeTones('祖母墨綠絨', '#164a3e', [
        { name: '午夜絲絨藍', dot: '#1c335c', filter: 'hue-rotate(55deg) saturate(1.15) brightness(1.0)' },
        { name: '波爾多酒紅絨', dot: '#661e2e', filter: 'hue-rotate(190deg) saturate(1.25) brightness(1.04)' },
        { name: '暗夜黑絲絨', dot: '#1e2026', filter: 'saturate(0.12) brightness(0.84) contrast(1.16)' },
      ]),
    },
    {
      id: 'suit_neochinese',
      name: '新中式暗紋立領盤扣西裝',
      subtitle: '中山立領 · 手工一字盤扣＋暗紋提花',
      category: 'suits',
      price: 4980,
      modelImg: '/assets/outfits/suit_neochinese.webp',
      cardImg: '/assets/outfits/suit_neochinese_card.webp',
      swatches: makeTones('墨黑暗紋', '#1e2128', [
        { name: '藏青雲紋', dot: '#23334d', filter: 'hue-rotate(190deg) saturate(1.4) brightness(1.06)' },
        { name: '黛灰亞麻', dot: '#4c525c', filter: 'brightness(1.24) contrast(0.95)' },
        { name: '暗紅織錦', dot: '#592429', filter: 'hue-rotate(320deg) saturate(1.45) brightness(1.05)' },
      ]),
    },

    // =========================================================================
    // 👖 牛仔丹寧專區 (4 套，完整展示水洗褪色與車縫線細節)
    // =========================================================================
    {
      id: 'denim_type3_mid',
      name: '經典中藍 Type-III 丹寧',
      subtitle: '銅色排扣金線明縫 · 全身中藍直筒牛',
      category: 'denim',
      price: 2680,
      modelImg: '/assets/outfits/denim_type3_mid.webp',
      cardImg: '/assets/outfits/denim_type3_mid_card.webp',
      swatches: makeTones('復古中藍', '#446d99', [
        { name: '懷舊湖水藍', dot: '#5f8fa3', filter: 'hue-rotate(-18deg) saturate(0.9) brightness(1.05)' },
        { name: '煙灰水洗藍', dot: '#5a6675', filter: 'saturate(0.32) brightness(0.96) contrast(1.05)' },
        { name: '深靛藍原牛', dot: '#243c5e', filter: 'brightness(0.78) contrast(1.18) saturate(1.15)' },
      ]),
    },
    {
      id: 'denim_light_wide',
      name: '懷舊淺藍闊腿丹寧套裝',
      subtitle: '冰川石洗褪色 · 寬鬆闊腿牛＋德訓鞋',
      category: 'denim',
      price: 2880,
      modelImg: '/assets/outfits/denim_light_wide.webp',
      cardImg: '/assets/outfits/denim_light_wide_card.webp',
      swatches: makeTones('冰川淺藍', '#8cb0d4', [
        { name: '灰白舊洗', dot: '#a8b0ba', filter: 'saturate(0.22) brightness(1.02)' },
        { name: '深水洗藍', dot: '#537699', filter: 'brightness(0.8) contrast(1.18) saturate(1.25)' },
        { name: '暖調懷舊藍', dot: '#7d92a3', filter: 'sepia(0.2) brightness(0.96)' },
      ]),
    },
    {
      id: 'denim_raw_indigo',
      name: '日式原牛深靛藍工裝',
      subtitle: '14.5oz 赤耳硬挺 · 海魂條紋＋高幫帆布',
      category: 'denim',
      price: 3480,
      modelImg: '/assets/outfits/denim_raw_indigo.webp',
      cardImg: '/assets/outfits/denim_raw_indigo_card.webp',
      swatches: makeTones('原色深靛藍', '#21314f', [
        { name: '墨黑赤耳', dot: '#22242b', filter: 'saturate(0.16) brightness(0.86) contrast(1.14)' },
        { name: '復古中靛', dot: '#395680', filter: 'brightness(1.18) saturate(1.1)' },
        { name: '藍灰水洗', dot: '#425269', filter: 'saturate(0.55) brightness(1.06)' },
      ]),
    },
    {
      id: 'denim_rock_charcoal',
      name: '暗黑搖滾炭黑水洗丹寧',
      subtitle: '雪花酸洗炭黑 · 連帽衛衣＋厚底馬丁靴',
      category: 'denim',
      price: 2980,
      modelImg: '/assets/outfits/denim_rock_charcoal.webp',
      cardImg: '/assets/outfits/denim_rock_charcoal_card.webp',
      swatches: makeTones('炭黑水洗', '#30333b', [
        { name: '煙燻中灰', dot: '#575b63', filter: 'brightness(1.22) contrast(0.95)' },
        { name: '暗黑午夜藍', dot: '#232e42', filter: 'hue-rotate(190deg) saturate(1.45) brightness(0.96)' },
        { name: '純黑搖滾', dot: '#16171c', filter: 'brightness(0.76) contrast(1.2)' },
      ]),
    },

    // =========================================================================
    // 🧥 潮流外套與大衣 (6 套)
    // =========================================================================
    {
      id: 'coat_camel_cashmere',
      name: '經典駝色羊絨長款大衣',
      subtitle: '雙面呢垂順長擺 · 絞花毛衣＋闊腿西褲',
      category: 'outerwear',
      price: 7280,
      modelImg: '/assets/outfits/coat_camel_cashmere.webp',
      cardImg: '/assets/outfits/coat_camel_cashmere_card.webp',
      swatches: makeTones('經典暖駝', '#b58858', [
        { name: '深炭灰大衣', dot: '#4a4e57', filter: 'saturate(0.14) brightness(0.78) contrast(1.16)' },
        { name: '軍綠橄欖呢', dot: '#5a664c', filter: 'hue-rotate(50deg) saturate(0.75) brightness(0.86)' },
        { name: '燕麥奶白駝', dot: '#ccb597', filter: 'brightness(1.12) saturate(0.75)' },
      ]),
    },
    {
      id: 'coat_khaki_trench',
      name: '英倫卡其雙排扣長風衣',
      subtitle: 'Trench Coat · 黑色高領＋光面皮靴',
      category: 'outerwear',
      price: 5880,
      modelImg: '/assets/outfits/coat_khaki_trench.webp',
      cardImg: '/assets/outfits/coat_khaki_trench_card.webp',
      swatches: makeTones('卡其蜜色', '#bda47c', [
        { name: '橄欖灰軍風', dot: '#6d705c', filter: 'hue-rotate(40deg) saturate(0.68) brightness(0.88)' },
        { name: '深炭灰風衣', dot: '#45484f', filter: 'saturate(0.16) brightness(0.76) contrast(1.18)' },
        { name: '焦糖琥珀', dot: '#a87d4c', filter: 'saturate(1.38) brightness(0.92)' },
      ]),
    },
    {
      id: 'out_biker_leather',
      name: '黑色啞光機車皮夾克',
      subtitle: '斜拉鏈翻領＋飛行員墨鏡＋馬丁靴',
      category: 'outerwear',
      price: 4580,
      modelImg: '/assets/outfits/out_biker_leather.webp',
      cardImg: '/assets/outfits/out_biker_leather_card.webp',
      swatches: makeTones('啞光曜黑革', '#1d1f24', [
        { name: '復古深棕革', dot: '#4c3224', filter: 'sepia(0.55) brightness(1.06) contrast(1.05)' },
        { name: '冷灰機車革', dot: '#454952', filter: 'brightness(1.22) contrast(0.95)' },
        { name: '極致亮黑革', dot: '#101115', filter: 'brightness(0.82) contrast(1.22)' },
      ]),
    },
    {
      id: 'out_ma1_bomber',
      name: '軍綠 MA-1 飛行員夾克',
      subtitle: '手臂拉鏈袋 · 白 Tee＋卡其多袋工裝褲',
      category: 'outerwear',
      price: 1980,
      modelImg: '/assets/outfits/out_ma1_bomber.webp',
      cardImg: '/assets/outfits/out_ma1_bomber_card.webp',
      swatches: makeTones('經典軍綠', '#4d5b40', [
        { name: '曜石炭黑', dot: '#282b33', filter: 'saturate(0.15) brightness(0.8) contrast(1.15)' },
        { name: '深海軍藍', dot: '#2c3d59', filter: 'hue-rotate(125deg) saturate(1.25) brightness(0.92)' },
        { name: '沙漠卡其', dot: '#a89674', filter: 'hue-rotate(-38deg) brightness(1.1) saturate(0.9)' },
      ]),
    },
    {
      id: 'out_detroit_work',
      name: '美式底特律工裝夾克',
      subtitle: '焦糖帆布＋深咖燈芯絨領＋工裝靴',
      category: 'outerwear',
      price: 2280,
      modelImg: '/assets/outfits/out_detroit_work.webp',
      cardImg: '/assets/outfits/out_detroit_work_card.webp',
      swatches: makeTones('焦糖棕帆布', '#9c6638', [
        { name: '復古軍綠', dot: '#4e5d45', filter: 'hue-rotate(70deg) saturate(0.7) brightness(0.88)' },
        { name: '水洗炭黑', dot: '#32353d', filter: 'saturate(0.12) brightness(0.76) contrast(1.18)' },
        { name: '沙灰工裝', dot: '#948b7e', filter: 'saturate(0.32) brightness(1.04)' },
      ]),
    },
    {
      id: 'out_gorpcore_shell',
      name: '都市機能拼色衝鋒衣',
      subtitle: 'Gorpcore 壓膠硬殼 · 黑色機能工裝褲',
      category: 'outerwear',
      price: 2980,
      modelImg: '/assets/outfits/out_gorpcore_shell.webp',
      cardImg: '/assets/outfits/out_gorpcore_shell_card.webp',
      swatches: makeTones('冰藍拼炭灰', '#2b78a3', [
        { name: '山系軍綠拼灰', dot: '#3e6e4e', filter: 'hue-rotate(-58deg) saturate(0.9) brightness(0.96)' },
        { name: '暖橙拼炭黑', dot: '#bd5a2f', filter: 'hue-rotate(155deg) saturate(1.15) brightness(0.98)' },
        { name: '暗黑全機能', dot: '#232730', filter: 'saturate(0.14) brightness(0.78) contrast(1.18)' },
      ]),
    },

    // =========================================================================
    // 👕 日常休閒系列 (3 套)
    // =========================================================================
    {
      id: 'casual_white_tee',
      name: '重磅純白 Boxy T 恤',
      subtitle: '精瘦俐落比例 · 卡其奇諾褲＋極簡小白鞋',
      category: 'casual',
      price: 1380,
      modelImg: '/assets/outfits/casual_white_tee.webp',
      cardImg: '/assets/outfits/casual_white_tee_card.webp',
      swatches: makeTones('純淨白＋卡其', '#f2f0ec', [
        { name: '淺霧灰＋卡其', dot: '#c5c7cc', filter: 'brightness(0.92) contrast(1.06) saturate(0.5)' },
        { name: '暖燕麥色系', dot: '#dfd5c3', filter: 'sepia(0.22) brightness(0.98)' },
        { name: '鼠尾草冷調', dot: '#a8b5a6', filter: 'hue-rotate(55deg) saturate(0.65) brightness(0.94)' },
      ]),
    },
    {
      id: 'casual_breton_stripe',
      name: '法式海魂條紋長袖衫',
      subtitle: '經典藍白橫條 · 垂感藏青西褲＋麂皮樂福',
      category: 'casual',
      price: 1980,
      modelImg: '/assets/outfits/casual_breton_stripe.webp',
      cardImg: '/assets/outfits/casual_breton_stripe_card.webp',
      swatches: makeTones('海軍藍白條', '#223354', [
        { name: '法式黑白條', dot: '#282a30', filter: 'saturate(0.15) contrast(1.08)' },
        { name: '復古酒紅條', dot: '#6e2934', filter: 'hue-rotate(120deg) saturate(1.1) brightness(0.98)' },
        { name: '橄欖米白條', dot: '#4d5c45', filter: 'hue-rotate(-85deg) saturate(0.85) brightness(0.98)' },
      ]),
    },
  ];

  const ITEM_MAP = {};
  ITEMS.forEach((it) => { ITEM_MAP[it.id] = it; });

  function getItemsByCategory(catId) {
    if (catId === 'all') return ITEMS;
    return ITEMS.filter((it) => it.category === catId);
  }

  return { CATEGORIES, ITEMS, ITEM_MAP, getItemsByCategory };
})();
