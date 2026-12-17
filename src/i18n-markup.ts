// Strings of the text markup tools (highlight, underline, strike through),
// in the app's 20 languages. Same rules as i18n-ocr.ts: optional keys in
// `Translations`, English fallback.

export interface MarkupStrings {
  annHighlight: string;
  annUnderlineText: string;
  annStrikeout: string;
  /** Tooltip of the Highlight tool; underline and strike through are its styles. */
  annHighlightHint: string;
}

export const MARKUP_EN: MarkupStrings = {
  annHighlight: "Highlight",
  annUnderlineText: "Underline",
  annStrikeout: "Strike through",
  annHighlightHint: "Highlight text: select it on the page",
};

export const MARKUP_TRANSLATIONS: Record<string, Partial<MarkupStrings>> = {
  fr: {
    annHighlight: "Surligner",
    annUnderlineText: "Souligner",
    annStrikeout: "Barrer",
    annHighlightHint: "Surligner du texte : sélectionnez-le sur la page",
  },
  es: {
    annHighlight: "Resaltar",
    annUnderlineText: "Subrayar",
    annStrikeout: "Tachar",
    annHighlightHint: "Resaltar texto: selecciónelo en la página",
  },
  pt: {
    annHighlight: "Realçar",
    annUnderlineText: "Sublinhar",
    annStrikeout: "Riscar",
    annHighlightHint: "Realçar texto: selecione-o na página",
  },
  de: {
    annHighlight: "Hervorheben",
    annUnderlineText: "Unterstreichen",
    annStrikeout: "Durchstreichen",
    annHighlightHint: "Text hervorheben: markieren Sie ihn auf der Seite",
  },
  ru: {
    annHighlight: "Маркер",
    annUnderlineText: "Подчеркнуть",
    annStrikeout: "Зачеркнуть",
    annHighlightHint: "Выделить текст маркером: выделите его на странице",
  },
  tr: {
    annHighlight: "Vurgula",
    annUnderlineText: "Altını çiz",
    annStrikeout: "Üstünü çiz",
    annHighlightHint: "Metni vurgula: sayfada seçin",
  },
  id: {
    annHighlight: "Sorot",
    annUnderlineText: "Garis bawah",
    annStrikeout: "Coret",
    annHighlightHint: "Sorot teks: pilih teksnya di halaman",
  },
  sw: {
    annHighlight: "Angazia",
    annUnderlineText: "Pigia mstari",
    annStrikeout: "Kata mstari",
    annHighlightHint: "Angazia maandishi: yachague kwenye ukurasa",
  },
  vi: {
    annHighlight: "Tô sáng",
    annUnderlineText: "Gạch chân",
    annStrikeout: "Gạch ngang",
    annHighlightHint: "Tô sáng văn bản: chọn văn bản trên trang",
  },
  ko: {
    annHighlight: "강조 표시",
    annUnderlineText: "밑줄",
    annStrikeout: "취소선",
    annHighlightHint: "텍스트 강조 표시: 페이지에서 텍스트를 선택하세요",
  },
  zh: {
    annHighlight: "高亮",
    annUnderlineText: "下划线",
    annStrikeout: "删除线",
    annHighlightHint: "高亮文本：在页面上选择文本",
  },
  ja: {
    annHighlight: "ハイライト",
    annUnderlineText: "下線",
    annStrikeout: "取り消し線",
    annHighlightHint: "テキストをハイライト：ページ上でテキストを選択します",
  },
  hi: {
    annHighlight: "हाइलाइट",
    annUnderlineText: "रेखांकित करें",
    annStrikeout: "काटें",
    annHighlightHint: "टेक्स्ट हाइलाइट करें: पेज पर उसे चुनें",
  },
  ar: {
    annHighlight: "تمييز",
    annUnderlineText: "تسطير",
    annStrikeout: "يتوسطه خط",
    annHighlightHint: "تمييز النص: حدّده على الصفحة",
  },
  bn: {
    annHighlight: "হাইলাইট",
    annUnderlineText: "আন্ডারলাইন",
    annStrikeout: "কেটে দিন",
    annHighlightHint: "লেখা হাইলাইট করুন: পৃষ্ঠায় লেখাটি নির্বাচন করুন",
  },
  ur: {
    annHighlight: "نمایاں کریں",
    annUnderlineText: "زیر خط",
    annStrikeout: "قلم زد کریں",
    annHighlightHint: "متن نمایاں کریں: صفحے پر اسے منتخب کریں",
  },
  mr: {
    annHighlight: "हायलाइट",
    annUnderlineText: "अधोरेखित करा",
    annStrikeout: "खोडा",
    annHighlightHint: "मजकूर हायलाइट करा: पानावर तो निवडा",
  },
  te: {
    annHighlight: "హైలైట్",
    annUnderlineText: "అండర్‌లైన్",
    annStrikeout: "కొట్టివేయి",
    annHighlightHint: "వచనాన్ని హైలైట్ చేయండి: పేజీలో దాన్ని ఎంచుకోండి",
  },
  ta: {
    annHighlight: "தனிப்படுத்து",
    annUnderlineText: "அடிக்கோடு",
    annStrikeout: "அடித்துவிடு",
    annHighlightHint: "உரையைத் தனிப்படுத்த: பக்கத்தில் அதைத் தேர்ந்தெடுக்கவும்",
  },
};
