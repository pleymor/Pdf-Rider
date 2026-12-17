// Strings of the Note tool (sticky-note comments), in the app's 20
// languages. Same rules as i18n-ocr.ts: optional keys in `Translations`,
// English fallback.

export interface NoteStrings {
  annNote: string;
  /** Tooltip of the Note tool. */
  annNoteHint: string;
  /** A note's icon, for screen readers: {text} is the start of its comment. */
  noteLabel: string;
  /** A note's icon when its comment is empty. */
  noteEmpty: string;
  /** The box the comment is typed in. */
  noteText: string;
  noteDelete: string;
  noteClose: string;
}

export const NOTES_EN: NoteStrings = {
  annNote: "Note",
  annNoteHint: "Pin a comment to a spot on the page, like a sticky note",
  noteLabel: "Note: {text}",
  noteEmpty: "Empty note",
  noteText: "Note text",
  noteDelete: "Delete note",
  noteClose: "Close note",
};

export const NOTES_TRANSLATIONS: Record<string, Partial<NoteStrings>> = {
  fr: {
    annNote: "Note",
    annNoteHint: "Épingler un commentaire à un endroit de la page, comme une note autocollante",
    noteLabel: "Note : {text}",
    noteEmpty: "Note vide",
    noteText: "Texte de la note",
    noteDelete: "Supprimer la note",
    noteClose: "Fermer la note",
  },
  es: {
    annNote: "Nota",
    annNoteHint: "Fijar un comentario en un punto de la página, como una nota adhesiva",
    noteLabel: "Nota: {text}",
    noteEmpty: "Nota vacía",
    noteText: "Texto de la nota",
    noteDelete: "Eliminar la nota",
    noteClose: "Cerrar la nota",
  },
  pt: {
    annNote: "Nota",
    annNoteHint: "Afixar um comentário num ponto da página, como uma nota adesiva",
    noteLabel: "Nota: {text}",
    noteEmpty: "Nota vazia",
    noteText: "Texto da nota",
    noteDelete: "Eliminar a nota",
    noteClose: "Fechar a nota",
  },
  de: {
    annNote: "Notiz",
    annNoteHint: "Einen Kommentar an eine Stelle der Seite heften, wie einen Haftzettel",
    noteLabel: "Notiz: {text}",
    noteEmpty: "Leere Notiz",
    noteText: "Text der Notiz",
    noteDelete: "Notiz löschen",
    noteClose: "Notiz schließen",
  },
  ru: {
    annNote: "Заметка",
    annNoteHint: "Прикрепить комментарий к месту на странице, как стикер",
    noteLabel: "Заметка: {text}",
    noteEmpty: "Пустая заметка",
    noteText: "Текст заметки",
    noteDelete: "Удалить заметку",
    noteClose: "Закрыть заметку",
  },
  tr: {
    annNote: "Not",
    annNoteHint: "Sayfadaki bir noktaya yapışkan not gibi bir yorum iliştirin",
    noteLabel: "Not: {text}",
    noteEmpty: "Boş not",
    noteText: "Not metni",
    noteDelete: "Notu sil",
    noteClose: "Notu kapat",
  },
  id: {
    annNote: "Catatan",
    annNoteHint: "Sematkan komentar di suatu titik pada halaman, seperti catatan tempel",
    noteLabel: "Catatan: {text}",
    noteEmpty: "Catatan kosong",
    noteText: "Teks catatan",
    noteDelete: "Hapus catatan",
    noteClose: "Tutup catatan",
  },
  sw: {
    annNote: "Dokezo",
    annNoteHint: "Bandika maoni mahali fulani kwenye ukurasa, kama karatasi ya kubandika",
    noteLabel: "Dokezo: {text}",
    noteEmpty: "Dokezo tupu",
    noteText: "Maandishi ya dokezo",
    noteDelete: "Futa dokezo",
    noteClose: "Funga dokezo",
  },
  vi: {
    annNote: "Ghi chú",
    annNoteHint: "Ghim một bình luận vào một chỗ trên trang, như giấy nhớ",
    noteLabel: "Ghi chú: {text}",
    noteEmpty: "Ghi chú trống",
    noteText: "Nội dung ghi chú",
    noteDelete: "Xóa ghi chú",
    noteClose: "Đóng ghi chú",
  },
  ko: {
    annNote: "메모",
    annNoteHint: "스티커 메모처럼 페이지의 한 곳에 댓글을 붙입니다",
    noteLabel: "메모: {text}",
    noteEmpty: "빈 메모",
    noteText: "메모 내용",
    noteDelete: "메모 삭제",
    noteClose: "메모 닫기",
  },
  zh: {
    annNote: "便笺",
    annNoteHint: "像便利贴一样，把评论贴在页面上的某个位置",
    noteLabel: "便笺：{text}",
    noteEmpty: "空便笺",
    noteText: "便笺内容",
    noteDelete: "删除便笺",
    noteClose: "关闭便笺",
  },
  ja: {
    annNote: "メモ",
    annNoteHint: "付箋のように、ページの一か所にコメントを貼り付けます",
    noteLabel: "メモ: {text}",
    noteEmpty: "空のメモ",
    noteText: "メモの本文",
    noteDelete: "メモを削除",
    noteClose: "メモを閉じる",
  },
  hi: {
    annNote: "नोट",
    annNoteHint: "स्टिकी नोट की तरह, पेज पर किसी जगह टिप्पणी लगाएँ",
    noteLabel: "नोट: {text}",
    noteEmpty: "खाली नोट",
    noteText: "नोट का टेक्स्ट",
    noteDelete: "नोट हटाएँ",
    noteClose: "नोट बंद करें",
  },
  ar: {
    annNote: "ملاحظة",
    annNoteHint: "ثبّت تعليقًا في موضع من الصفحة، كورقة ملاحظات لاصقة",
    noteLabel: "ملاحظة: {text}",
    noteEmpty: "ملاحظة فارغة",
    noteText: "نص الملاحظة",
    noteDelete: "حذف الملاحظة",
    noteClose: "إغلاق الملاحظة",
  },
  bn: {
    annNote: "নোট",
    annNoteHint: "স্টিকি নোটের মতো পৃষ্ঠার কোনো জায়গায় একটি মন্তব্য লাগান",
    noteLabel: "নোট: {text}",
    noteEmpty: "খালি নোট",
    noteText: "নোটের লেখা",
    noteDelete: "নোট মুছুন",
    noteClose: "নোট বন্ধ করুন",
  },
  ur: {
    annNote: "نوٹ",
    annNoteHint: "چپکنے والے نوٹ کی طرح صفحے پر کسی جگہ تبصرہ لگائیں",
    noteLabel: "نوٹ: {text}",
    noteEmpty: "خالی نوٹ",
    noteText: "نوٹ کا متن",
    noteDelete: "نوٹ حذف کریں",
    noteClose: "نوٹ بند کریں",
  },
  mr: {
    annNote: "टीप",
    annNoteHint: "चिकट चिठ्ठीसारखी, पानावरील एखाद्या जागी टिप्पणी लावा",
    noteLabel: "टीप: {text}",
    noteEmpty: "रिकामी टीप",
    noteText: "टिपेचा मजकूर",
    noteDelete: "टीप हटवा",
    noteClose: "टीप बंद करा",
  },
  te: {
    annNote: "నోట్",
    annNoteHint: "స్టిక్కీ నోట్ లాగా, పేజీలో ఒక చోట వ్యాఖ్యను అతికించండి",
    noteLabel: "నోట్: {text}",
    noteEmpty: "ఖాళీ నోట్",
    noteText: "నోట్ పాఠ్యం",
    noteDelete: "నోట్‌ను తొలగించండి",
    noteClose: "నోట్‌ను మూసివేయండి",
  },
  ta: {
    annNote: "குறிப்பு",
    annNoteHint: "ஒட்டும் குறிப்பு போல, பக்கத்தின் ஓர் இடத்தில் கருத்தை ஒட்டவும்",
    noteLabel: "குறிப்பு: {text}",
    noteEmpty: "வெற்றுக் குறிப்பு",
    noteText: "குறிப்பின் உரை",
    noteDelete: "குறிப்பை நீக்கு",
    noteClose: "குறிப்பை மூடு",
  },
};
