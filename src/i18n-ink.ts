// Strings of the Draw tool (freehand drawing: its pen, its eraser), in the
// app's 20 languages. Same rules as i18n-ocr.ts: optional keys in
// `Translations`, English fallback.

export interface InkStrings {
  annDraw: string;
  /** Tooltip of the Draw tool. */
  annDrawHint: string;
  annEraser: string;
  /** The pen's line width, in points. */
  annPenWidth: string;
  /** Toggle: the pen draws with the signature's calligraphy nib (thick and thin strokes) instead of a round tip. */
  annNibCalligraphy: string;
}

export const INK_EN: InkStrings = {
  annDraw: "Draw",
  annDrawHint: "Draw by hand on the page, with the mouse, a pen or a finger",
  annEraser: "Eraser",
  annPenWidth: "Pen width",
  annNibCalligraphy: "Calligraphy nib",
};

export const INK_TRANSLATIONS: Record<string, Partial<InkStrings>> = {
  fr: {
    annDraw: "Dessiner",
    annDrawHint: "Dessiner à main levée sur la page, à la souris, au stylet ou au doigt",
    annEraser: "Gomme",
    annPenWidth: "Épaisseur du stylo",
    annNibCalligraphy: "Plume calligraphique",
  },
  es: {
    annDraw: "Dibujar",
    annDrawHint: "Dibujar a mano alzada en la página, con el ratón, un lápiz o el dedo",
    annEraser: "Borrador",
    annPenWidth: "Grosor del lápiz",
    annNibCalligraphy: "Plumilla caligráfica",
  },
  pt: {
    annDraw: "Desenhar",
    annDrawHint: "Desenhar à mão livre na página, com o rato, uma caneta ou o dedo",
    annEraser: "Borracha",
    annPenWidth: "Espessura da caneta",
    annNibCalligraphy: "Aparo caligráfico",
  },
  de: {
    annDraw: "Zeichnen",
    annDrawHint: "Freihand auf der Seite zeichnen, mit der Maus, einem Stift oder dem Finger",
    annEraser: "Radierer",
    annPenWidth: "Stiftbreite",
    annNibCalligraphy: "Kalligrafiefeder",
  },
  ru: {
    annDraw: "Рисовать",
    annDrawHint: "Рисовать от руки на странице мышью, пером или пальцем",
    annEraser: "Ластик",
    annPenWidth: "Толщина пера",
    annNibCalligraphy: "Каллиграфическое перо",
  },
  tr: {
    annDraw: "Çiz",
    annDrawHint: "Sayfaya fare, kalem veya parmakla serbest çizim yapın",
    annEraser: "Silgi",
    annPenWidth: "Kalem kalınlığı",
    annNibCalligraphy: "Kaligrafi ucu",
  },
  id: {
    annDraw: "Gambar",
    annDrawHint: "Menggambar bebas di halaman dengan mouse, pena, atau jari",
    annEraser: "Penghapus",
    annPenWidth: "Ketebalan pena",
    annNibCalligraphy: "Mata pena kaligrafi",
  },
  sw: {
    annDraw: "Chora",
    annDrawHint: "Chora kwa mkono kwenye ukurasa, kwa kipanya, kalamu au kidole",
    annEraser: "Kifutio",
    annPenWidth: "Unene wa kalamu",
    annNibCalligraphy: "Ncha ya kalamu ya kaligrafia",
  },
  vi: {
    annDraw: "Vẽ",
    annDrawHint: "Vẽ tự do trên trang bằng chuột, bút hoặc ngón tay",
    annEraser: "Tẩy",
    annPenWidth: "Độ dày nét bút",
    annNibCalligraphy: "Ngòi bút thư pháp",
  },
  ko: {
    annDraw: "그리기",
    annDrawHint: "마우스, 펜 또는 손가락으로 페이지에 자유롭게 그리기",
    annEraser: "지우개",
    annPenWidth: "펜 굵기",
    annNibCalligraphy: "캘리그래피 펜촉",
  },
  zh: {
    annDraw: "绘制",
    annDrawHint: "用鼠标、手写笔或手指在页面上手绘",
    annEraser: "橡皮擦",
    annPenWidth: "笔的粗细",
    annNibCalligraphy: "书法笔尖",
  },
  ja: {
    annDraw: "描画",
    annDrawHint: "マウス、ペン、指でページに手書きします",
    annEraser: "消しゴム",
    annPenWidth: "ペンの太さ",
    annNibCalligraphy: "カリグラフィーペン先",
  },
  hi: {
    annDraw: "ड्रॉ करें",
    annDrawHint: "माउस, पेन या उंगली से पेज पर हाथ से बनाएँ",
    annEraser: "इरेज़र",
    annPenWidth: "पेन की मोटाई",
    annNibCalligraphy: "कैलीग्राफ़ी निब",
  },
  ar: {
    annDraw: "رسم",
    annDrawHint: "ارسم بحرية على الصفحة بالفأرة أو القلم أو الإصبع",
    annEraser: "ممحاة",
    annPenWidth: "سُمك القلم",
    annNibCalligraphy: "سنّ قلم الخط",
  },
  bn: {
    annDraw: "আঁকুন",
    annDrawHint: "মাউস, পেন বা আঙুল দিয়ে পৃষ্ঠায় হাতে আঁকুন",
    annEraser: "ইরেজার",
    annPenWidth: "পেনের পুরুত্ব",
    annNibCalligraphy: "ক্যালিগ্রাফি নিব",
  },
  ur: {
    annDraw: "ڈرا کریں",
    annDrawHint: "ماؤس، قلم یا انگلی سے صفحے پر ہاتھ سے بنائیں",
    annEraser: "ربڑ",
    annPenWidth: "قلم کی موٹائی",
    annNibCalligraphy: "خطاطی کی نب",
  },
  mr: {
    annDraw: "रेखाटा",
    annDrawHint: "माउस, पेन किंवा बोटाने पानावर हाताने रेखाटा",
    annEraser: "खोडरबर",
    annPenWidth: "पेनची जाडी",
    annNibCalligraphy: "सुलेखन निब",
  },
  te: {
    annDraw: "గీయండి",
    annDrawHint: "మౌస్, పెన్ లేదా వేలితో పేజీపై చేతితో గీయండి",
    annEraser: "ఎరేజర్",
    annPenWidth: "పెన్ మందం",
    annNibCalligraphy: "కాలిగ్రఫీ నిబ్",
  },
  ta: {
    annDraw: "வரை",
    annDrawHint: "மவுஸ், பேனா அல்லது விரலால் பக்கத்தில் கையால் வரையவும்",
    annEraser: "அழிப்பான்",
    annPenWidth: "பேனா தடிமன்",
    annNibCalligraphy: "எழுத்தணி முனை",
  },
};
