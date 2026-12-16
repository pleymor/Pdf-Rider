// Strings of the Microsoft Store rating prompt (Store build only, #41), in
// the app's 20 languages. Same rules as i18n-rider.ts: every key optional in
// `Translations`, English fallback. The prompt offers nothing in exchange and
// does not ask whether the person likes the app first: every "Rate" opens the
// Store's own rating dialog, whatever the stars.

export interface RatingStrings {
  /** The prompt, shown rarely after a task that worked. */
  ratingPrompt: string;
  /** Opens the Store's rating dialog. */
  ratingRate: string;
  /** Never shows the prompt again. */
  ratingNever: string;
}

export const RATING_EN: RatingStrings = {
  ratingPrompt: "Would you rate PDF Rider on the Microsoft Store? Every rating, good or bad, helps others choose.",
  ratingRate: "Rate",
  ratingNever: "Don’t ask again",
};

export const RATING_TRANSLATIONS: Record<string, Partial<RatingStrings>> = {
  fr: {
    ratingPrompt: "Voulez-vous noter PDF Rider sur le Microsoft Store ? Chaque note, bonne ou mauvaise, aide les autres à choisir.",
    ratingRate: "Noter",
    ratingNever: "Ne plus demander",
  },
  zh: {
    ratingPrompt: "愿意在 Microsoft Store 上为 PDF Rider 评分吗？无论好坏，每一个评分都能帮助他人做出选择。",
    ratingRate: "评分",
    ratingNever: "不再询问",
  },
  hi: {
    ratingPrompt: "क्या आप Microsoft Store पर PDF Rider को रेटिंग देंगे? हर रेटिंग, अच्छी हो या बुरी, दूसरों को चुनने में मदद करती है।",
    ratingRate: "रेटिंग दें",
    ratingNever: "फिर से न पूछें",
  },
  es: {
    ratingPrompt: "¿Quieres valorar PDF Rider en Microsoft Store? Cada valoración, buena o mala, ayuda a otros a elegir.",
    ratingRate: "Valorar",
    ratingNever: "No volver a preguntar",
  },
  ar: {
    ratingPrompt: "هل تود تقييم PDF Rider على Microsoft Store؟ كل تقييم، جيدًا كان أو سيئًا، يساعد الآخرين على الاختيار.",
    ratingRate: "تقييم",
    ratingNever: "لا تسأل مجددًا",
  },
  bn: {
    ratingPrompt: "আপনি কি Microsoft Store-এ PDF Rider-কে রেটিং দেবেন? ভালো হোক বা খারাপ, প্রতিটি রেটিং অন্যদের বেছে নিতে সাহায্য করে।",
    ratingRate: "রেটিং দিন",
    ratingNever: "আর জিজ্ঞাসা করবেন না",
  },
  ru: {
    ratingPrompt: "Оцените PDF Rider в Microsoft Store? Любая оценка, хорошая или плохая, помогает другим сделать выбор.",
    ratingRate: "Оценить",
    ratingNever: "Больше не спрашивать",
  },
  pt: {
    ratingPrompt: "Quer avaliar o PDF Rider na Microsoft Store? Cada avaliação, boa ou má, ajuda outras pessoas a escolher.",
    ratingRate: "Avaliar",
    ratingNever: "Não perguntar novamente",
  },
  ur: {
    ratingPrompt: "کیا آپ Microsoft Store پر PDF Rider کو ریٹنگ دیں گے؟ ہر ریٹنگ، اچھی ہو یا بری، دوسروں کو انتخاب میں مدد دیتی ہے۔",
    ratingRate: "ریٹنگ دیں",
    ratingNever: "دوبارہ نہ پوچھیں",
  },
  id: {
    ratingPrompt: "Maukah Anda memberi rating PDF Rider di Microsoft Store? Setiap rating, baik atau buruk, membantu orang lain memilih.",
    ratingRate: "Beri rating",
    ratingNever: "Jangan tanya lagi",
  },
  de: {
    ratingPrompt: "Möchten Sie PDF Rider im Microsoft Store bewerten? Jede Bewertung, ob gut oder schlecht, hilft anderen bei der Wahl.",
    ratingRate: "Bewerten",
    ratingNever: "Nicht mehr fragen",
  },
  ja: {
    ratingPrompt: "Microsoft Store で PDF Rider を評価していただけますか？良い評価も悪い評価も、ほかの人が選ぶ助けになります。",
    ratingRate: "評価する",
    ratingNever: "今後表示しない",
  },
  sw: {
    ratingPrompt: "Je, ungependa kukadiria PDF Rider kwenye Microsoft Store? Kila ukadiriaji, mzuri au mbaya, huwasaidia wengine kuchagua.",
    ratingRate: "Kadiria",
    ratingNever: "Usiulize tena",
  },
  mr: {
    ratingPrompt: "तुम्ही Microsoft Store वर PDF Rider ला रेटिंग द्याल का? चांगले असो की वाईट, प्रत्येक रेटिंग इतरांना निवडण्यास मदत करते.",
    ratingRate: "रेटिंग द्या",
    ratingNever: "पुन्हा विचारू नका",
  },
  te: {
    ratingPrompt: "Microsoft Store లో PDF Rider కి రేటింగ్ ఇస్తారా? మంచిదైనా చెడ్డదైనా, ప్రతి రేటింగ్ ఇతరులు ఎంచుకోవడానికి సహాయపడుతుంది.",
    ratingRate: "రేటింగ్ ఇవ్వండి",
    ratingNever: "మళ్లీ అడగవద్దు",
  },
  tr: {
    ratingPrompt: "PDF Rider’ı Microsoft Store’da puanlamak ister misiniz? İyi ya da kötü, her puan başkalarının seçim yapmasına yardımcı olur.",
    ratingRate: "Puanla",
    ratingNever: "Bir daha sorma",
  },
  ta: {
    ratingPrompt: "Microsoft Store இல் PDF Rider-ஐ மதிப்பிட விரும்புகிறீர்களா? நல்லதோ கெட்டதோ, ஒவ்வொரு மதிப்பீடும் மற்றவர்கள் தேர்வு செய்ய உதவுகிறது.",
    ratingRate: "மதிப்பிடு",
    ratingNever: "மீண்டும் கேட்க வேண்டாம்",
  },
  vi: {
    ratingPrompt: "Bạn có muốn đánh giá PDF Rider trên Microsoft Store không? Mỗi đánh giá, dù tốt hay xấu, đều giúp người khác lựa chọn.",
    ratingRate: "Đánh giá",
    ratingNever: "Không hỏi lại",
  },
  ko: {
    ratingPrompt: "Microsoft Store에서 PDF Rider를 평가해 주시겠어요? 좋든 나쁘든 모든 평가가 다른 사람들의 선택에 도움이 됩니다.",
    ratingRate: "평가하기",
    ratingNever: "다시 묻지 않기",
  },
};
