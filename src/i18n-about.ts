// Strings of Settings › About (author, version, release date, links), in the
// app's 20 languages. Same rules as i18n-rider.ts: every key optional in
// `Translations`, English fallback, {name}-style placeholders.

export interface AboutStrings {
  aboutAuthor: string;
  aboutVersion: string;
  aboutReleaseDate: string;
  /** A build that is not a release, with no known date. */
  aboutDevBuild: string;
  /** A build that is not a release, dated by its last commit. */
  aboutDevBuildOn: string;
  aboutSourceCode: string;
  aboutLicense: string;
}

export const ABOUT_EN: AboutStrings = {
  aboutAuthor: "Author",
  aboutVersion: "Version",
  aboutReleaseDate: "Release date",
  aboutDevBuild: "Development build",
  aboutDevBuildOn: "Development build (commit of {date})",
  aboutSourceCode: "Source code on GitHub",
  aboutLicense: "MIT licence",
};

export const ABOUT_TRANSLATIONS: Record<string, Partial<AboutStrings>> = {
  fr: {
    aboutAuthor: "Auteur",
    aboutVersion: "Version",
    aboutReleaseDate: "Date de sortie",
    aboutDevBuild: "Version de développement",
    aboutDevBuildOn: "Version de développement (commit du {date})",
    aboutSourceCode: "Code source sur GitHub",
    aboutLicense: "Licence MIT",
  },
  zh: {
    aboutAuthor: "作者",
    aboutVersion: "版本",
    aboutReleaseDate: "发布日期",
    aboutDevBuild: "开发版本",
    aboutDevBuildOn: "开发版本（提交于 {date}）",
    aboutSourceCode: "GitHub 上的源代码",
    aboutLicense: "MIT 许可证",
  },
  hi: {
    aboutAuthor: "लेखक",
    aboutVersion: "संस्करण",
    aboutReleaseDate: "रिलीज़ की तारीख",
    aboutDevBuild: "डेवलपमेंट बिल्ड",
    aboutDevBuildOn: "डेवलपमेंट बिल्ड ({date} का कमिट)",
    aboutSourceCode: "GitHub पर सोर्स कोड",
    aboutLicense: "MIT लाइसेंस",
  },
  es: {
    aboutAuthor: "Autor",
    aboutVersion: "Versión",
    aboutReleaseDate: "Fecha de publicación",
    aboutDevBuild: "Versión de desarrollo",
    aboutDevBuildOn: "Versión de desarrollo (commit del {date})",
    aboutSourceCode: "Código fuente en GitHub",
    aboutLicense: "Licencia MIT",
  },
  ar: {
    aboutAuthor: "المؤلف",
    aboutVersion: "الإصدار",
    aboutReleaseDate: "تاريخ الإصدار",
    aboutDevBuild: "نسخة تطوير",
    aboutDevBuildOn: "نسخة تطوير (إيداع بتاريخ {date})",
    aboutSourceCode: "الشيفرة المصدرية على GitHub",
    aboutLicense: "ترخيص MIT",
  },
  bn: {
    aboutAuthor: "লেখক",
    aboutVersion: "সংস্করণ",
    aboutReleaseDate: "প্রকাশের তারিখ",
    aboutDevBuild: "ডেভেলপমেন্ট বিল্ড",
    aboutDevBuildOn: "ডেভেলপমেন্ট বিল্ড ({date} তারিখের কমিট)",
    aboutSourceCode: "GitHub-এ সোর্স কোড",
    aboutLicense: "MIT লাইসেন্স",
  },
  ru: {
    aboutAuthor: "Автор",
    aboutVersion: "Версия",
    aboutReleaseDate: "Дата выпуска",
    aboutDevBuild: "Сборка для разработки",
    aboutDevBuildOn: "Сборка для разработки (коммит от {date})",
    aboutSourceCode: "Исходный код на GitHub",
    aboutLicense: "Лицензия MIT",
  },
  pt: {
    aboutAuthor: "Autor",
    aboutVersion: "Versão",
    aboutReleaseDate: "Data de lançamento",
    aboutDevBuild: "Versão de desenvolvimento",
    aboutDevBuildOn: "Versão de desenvolvimento (commit de {date})",
    aboutSourceCode: "Código-fonte no GitHub",
    aboutLicense: "Licença MIT",
  },
  ur: {
    aboutAuthor: "مصنف",
    aboutVersion: "ورژن",
    aboutReleaseDate: "ریلیز کی تاریخ",
    aboutDevBuild: "ڈیولپمنٹ بلڈ",
    aboutDevBuildOn: "ڈیولپمنٹ بلڈ ({date} کا کمٹ)",
    aboutSourceCode: "GitHub پر سورس کوڈ",
    aboutLicense: "MIT لائسنس",
  },
  id: {
    aboutAuthor: "Pembuat",
    aboutVersion: "Versi",
    aboutReleaseDate: "Tanggal rilis",
    aboutDevBuild: "Build pengembangan",
    aboutDevBuildOn: "Build pengembangan (commit tanggal {date})",
    aboutSourceCode: "Kode sumber di GitHub",
    aboutLicense: "Lisensi MIT",
  },
  de: {
    aboutAuthor: "Autor",
    aboutVersion: "Version",
    aboutReleaseDate: "Veröffentlicht am",
    aboutDevBuild: "Entwicklungsversion",
    aboutDevBuildOn: "Entwicklungsversion (Commit vom {date})",
    aboutSourceCode: "Quellcode auf GitHub",
    aboutLicense: "MIT-Lizenz",
  },
  ja: {
    aboutAuthor: "作者",
    aboutVersion: "バージョン",
    aboutReleaseDate: "リリース日",
    aboutDevBuild: "開発版",
    aboutDevBuildOn: "開発版 ({date} のコミット)",
    aboutSourceCode: "GitHub のソース コード",
    aboutLicense: "MIT ライセンス",
  },
  sw: {
    aboutAuthor: "Mwandishi",
    aboutVersion: "Toleo",
    aboutReleaseDate: "Tarehe ya kutolewa",
    aboutDevBuild: "Toleo la uundaji",
    aboutDevBuildOn: "Toleo la uundaji (commit ya {date})",
    aboutSourceCode: "Msimbo chanzo kwenye GitHub",
    aboutLicense: "Leseni ya MIT",
  },
  mr: {
    aboutAuthor: "लेखक",
    aboutVersion: "आवृत्ती",
    aboutReleaseDate: "प्रकाशन तारीख",
    aboutDevBuild: "डेव्हलपमेंट बिल्ड",
    aboutDevBuildOn: "डेव्हलपमेंट बिल्ड ({date} रोजीचा कमिट)",
    aboutSourceCode: "GitHub वरील सोर्स कोड",
    aboutLicense: "MIT परवाना",
  },
  te: {
    aboutAuthor: "రచయిత",
    aboutVersion: "వెర్షన్",
    aboutReleaseDate: "విడుదల తేదీ",
    aboutDevBuild: "డెవలప్‌మెంట్ బిల్డ్",
    aboutDevBuildOn: "డెవలప్‌మెంట్ బిల్డ్ ({date} నాటి కమిట్)",
    aboutSourceCode: "GitHub లో సోర్స్ కోడ్",
    aboutLicense: "MIT లైసెన్స్",
  },
  tr: {
    aboutAuthor: "Geliştirici",
    aboutVersion: "Sürüm",
    aboutReleaseDate: "Yayın tarihi",
    aboutDevBuild: "Geliştirme sürümü",
    aboutDevBuildOn: "Geliştirme sürümü ({date} tarihli commit)",
    aboutSourceCode: "GitHub'da kaynak kodu",
    aboutLicense: "MIT lisansı",
  },
  ta: {
    aboutAuthor: "ஆசிரியர்",
    aboutVersion: "பதிப்பு",
    aboutReleaseDate: "வெளியீட்டுத் தேதி",
    aboutDevBuild: "உருவாக்கப் பதிப்பு",
    aboutDevBuildOn: "உருவாக்கப் பதிப்பு ({date} அன்றைய கமிட்)",
    aboutSourceCode: "GitHub-இல் மூலக் குறியீடு",
    aboutLicense: "MIT உரிமம்",
  },
  vi: {
    aboutAuthor: "Tác giả",
    aboutVersion: "Phiên bản",
    aboutReleaseDate: "Ngày phát hành",
    aboutDevBuild: "Bản phát triển",
    aboutDevBuildOn: "Bản phát triển (commit ngày {date})",
    aboutSourceCode: "Mã nguồn trên GitHub",
    aboutLicense: "Giấy phép MIT",
  },
  ko: {
    aboutAuthor: "제작자",
    aboutVersion: "버전",
    aboutReleaseDate: "출시일",
    aboutDevBuild: "개발 빌드",
    aboutDevBuildOn: "개발 빌드({date} 커밋)",
    aboutSourceCode: "GitHub의 소스 코드",
    aboutLicense: "MIT 라이선스",
  },
};
