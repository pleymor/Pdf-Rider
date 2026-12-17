//! A content stream, cut into its operations, each with the byte range it
//! takes in the stream, so that redaction can copy every operation it does not
//! change exactly as it was and rewrite only the ones under a mark.
//!
//! lopdf's own content parser is not used here: it stops silently at the
//! first operation it cannot read (an inline image with a filter, say) and
//! returns what came before, so the rest of the page would be lost.

use lopdf::{Dictionary, Object, StringFormat};

/// One operation: its operands, its operator, and the bytes it spans
/// (`start..end`, from its first operand to the end of its operator; an
/// inline image runs from `BI` to the end of `EI`).
#[derive(Debug, Clone)]
pub struct Op {
    pub operator: String,
    pub operands: Vec<Object>,
    pub start: usize,
    pub end: usize,
}

fn is_white(c: u8) -> bool {
    matches!(c, b'\0' | b'\t' | b'\n' | b'\x0c' | b'\r' | b' ')
}

fn is_delim(c: u8) -> bool {
    matches!(c, b'(' | b')' | b'<' | b'>' | b'[' | b']' | b'{' | b'}' | b'/' | b'%')
}

fn is_regular(c: u8) -> bool {
    !is_white(c) && !is_delim(c)
}

struct Lexer<'a> {
    data: &'a [u8],
    pos: usize,
}

enum Token {
    Obj(Object),
    Keyword(String),
    ArrayEnd,
    DictEnd,
}

impl<'a> Lexer<'a> {
    fn skip_space(&mut self) {
        while self.pos < self.data.len() {
            let c = self.data[self.pos];
            if is_white(c) {
                self.pos += 1;
            } else if c == b'%' {
                while self.pos < self.data.len() && !matches!(self.data[self.pos], b'\r' | b'\n') {
                    self.pos += 1;
                }
            } else {
                break;
            }
        }
    }

    fn peek(&self) -> Option<u8> {
        self.data.get(self.pos).copied()
    }

    fn token(&mut self) -> Result<Option<Token>, String> {
        self.skip_space();
        let Some(c) = self.peek() else { return Ok(None) };
        match c {
            b'/' => {
                self.pos += 1;
                Ok(Some(Token::Obj(Object::Name(self.name_body()))))
            }
            b'(' => Ok(Some(Token::Obj(self.literal()?))),
            b'<' => {
                if self.data.get(self.pos + 1) == Some(&b'<') {
                    self.pos += 2;
                    Ok(Some(Token::Obj(Object::Dictionary(self.dict_body()?))))
                } else {
                    Ok(Some(Token::Obj(self.hex()?)))
                }
            }
            b'>' => {
                if self.data.get(self.pos + 1) == Some(&b'>') {
                    self.pos += 2;
                    Ok(Some(Token::DictEnd))
                } else {
                    Err(format!("unexpected '>' at {}", self.pos))
                }
            }
            b'[' => {
                self.pos += 1;
                let mut items = Vec::new();
                loop {
                    match self.token()? {
                        Some(Token::Obj(o)) => items.push(o),
                        Some(Token::ArrayEnd) => break,
                        Some(Token::Keyword(k)) => return Err(format!("keyword {k} in an array")),
                        Some(Token::DictEnd) => return Err("'>>' in an array".into()),
                        None => return Err("unterminated array".into()),
                    }
                }
                Ok(Some(Token::Obj(Object::Array(items))))
            }
            b']' => {
                self.pos += 1;
                Ok(Some(Token::ArrayEnd))
            }
            b')' | b'{' | b'}' => Err(format!("unexpected '{}' at {}", c as char, self.pos)),
            _ => {
                let start = self.pos;
                while self.pos < self.data.len() && is_regular(self.data[self.pos]) {
                    self.pos += 1;
                }
                let word = &self.data[start..self.pos];
                if let Some(n) = number(word) {
                    return Ok(Some(Token::Obj(n)));
                }
                match word {
                    b"true" => Ok(Some(Token::Obj(Object::Boolean(true)))),
                    b"false" => Ok(Some(Token::Obj(Object::Boolean(false)))),
                    b"null" => Ok(Some(Token::Obj(Object::Null))),
                    _ => Ok(Some(Token::Keyword(String::from_utf8_lossy(word).into_owned()))),
                }
            }
        }
    }

    fn name_body(&mut self) -> Vec<u8> {
        let mut out = Vec::new();
        while self.pos < self.data.len() && is_regular(self.data[self.pos]) {
            let c = self.data[self.pos];
            if c == b'#' && self.pos + 2 < self.data.len() {
                if let (Some(h), Some(l)) = (hex_val(self.data[self.pos + 1]), hex_val(self.data[self.pos + 2])) {
                    out.push(h * 16 + l);
                    self.pos += 3;
                    continue;
                }
            }
            out.push(c);
            self.pos += 1;
        }
        out
    }

    fn literal(&mut self) -> Result<Object, String> {
        self.pos += 1; // (
        let mut depth = 1;
        let mut out = Vec::new();
        while self.pos < self.data.len() {
            let c = self.data[self.pos];
            self.pos += 1;
            match c {
                b'\\' => {
                    let Some(&e) = self.data.get(self.pos) else { break };
                    self.pos += 1;
                    match e {
                        b'n' => out.push(b'\n'),
                        b'r' => out.push(b'\r'),
                        b't' => out.push(b'\t'),
                        b'b' => out.push(8),
                        b'f' => out.push(12),
                        b'\r' => {
                            if self.data.get(self.pos) == Some(&b'\n') {
                                self.pos += 1;
                            }
                        }
                        b'\n' => {}
                        b'0'..=b'7' => {
                            let mut v = (e - b'0') as u32;
                            for _ in 0..2 {
                                match self.data.get(self.pos) {
                                    Some(&d @ b'0'..=b'7') => {
                                        v = v * 8 + (d - b'0') as u32;
                                        self.pos += 1;
                                    }
                                    _ => break,
                                }
                            }
                            out.push((v & 0xFF) as u8);
                        }
                        other => out.push(other),
                    }
                }
                b'(' => {
                    depth += 1;
                    out.push(c);
                }
                b')' => {
                    depth -= 1;
                    if depth == 0 {
                        return Ok(Object::String(out, StringFormat::Literal));
                    }
                    out.push(c);
                }
                _ => out.push(c),
            }
        }
        Err("unterminated string".into())
    }

    fn hex(&mut self) -> Result<Object, String> {
        self.pos += 1; // <
        let mut digits = Vec::new();
        while self.pos < self.data.len() {
            let c = self.data[self.pos];
            self.pos += 1;
            if c == b'>' {
                if digits.len() % 2 == 1 {
                    digits.push(0);
                }
                let bytes = digits.chunks(2).map(|p| p[0] * 16 + p[1]).collect();
                return Ok(Object::String(bytes, StringFormat::Hexadecimal));
            }
            if is_white(c) {
                continue;
            }
            digits.push(hex_val(c).ok_or_else(|| format!("bad hex digit at {}", self.pos - 1))?);
        }
        Err("unterminated hex string".into())
    }

    fn dict_body(&mut self) -> Result<Dictionary, String> {
        let mut d = Dictionary::new();
        loop {
            match self.token()? {
                Some(Token::DictEnd) => return Ok(d),
                Some(Token::Obj(Object::Name(key))) => match self.token()? {
                    Some(Token::Obj(v)) => d.set(key, v),
                    _ => return Err("dictionary value missing".into()),
                },
                _ => return Err("bad dictionary".into()),
            }
        }
    }

    /// After `BI`: the image's entries up to `ID`, then its data up to `EI`.
    fn inline_image(&mut self) -> Result<Dictionary, String> {
        let mut d = Dictionary::new();
        loop {
            match self.token()? {
                Some(Token::Keyword(k)) if k == "ID" => break,
                Some(Token::Obj(Object::Name(key))) => match self.token()? {
                    Some(Token::Obj(v)) => d.set(key, v),
                    _ => return Err("inline image entry without value".into()),
                },
                _ => return Err("bad inline image dictionary".into()),
            }
        }
        // One white-space character separates ID from the data.
        self.pos += 1;
        let data_start = self.pos;
        // The data's length, when it can be told (no filter); otherwise the first
        // "EI" between white space.
        if let Some(len) = inline_length(&d) {
            let after = data_start + len;
            let mut p = after;
            while p < self.data.len() && is_white(self.data[p]) {
                p += 1;
            }
            if self.data.get(p..p + 2) == Some(b"EI") && self.data.get(p + 2).is_none_or(|&c| !is_regular(c)) {
                self.pos = p + 2;
                return Ok(d);
            }
        }
        let mut p = data_start;
        while p + 2 <= self.data.len() {
            if &self.data[p..p + 2] == b"EI"
                && p > data_start
                && is_white(self.data[p - 1])
                && self.data.get(p + 2).is_none_or(|&c| is_white(c))
            {
                self.pos = p + 2;
                return Ok(d);
            }
            p += 1;
        }
        Err("inline image without EI".into())
    }
}

/// Bytes of an unfiltered inline image, from its width, height, bits and colours.
fn inline_length(d: &Dictionary) -> Option<usize> {
    let get = |a: &[u8], b: &[u8]| d.get(a).or_else(|_| d.get(b)).ok();
    if get(b"F", b"Filter").is_some() {
        return None;
    }
    let w = get(b"W", b"Width")?.as_i64().ok()? as usize;
    let h = get(b"H", b"Height")?.as_i64().ok()? as usize;
    let mask = matches!(get(b"IM", b"ImageMask"), Some(Object::Boolean(true)));
    let bpc = if mask { 1 } else { get(b"BPC", b"BitsPerComponent")?.as_i64().ok()? as usize };
    let n = if mask {
        1
    } else {
        match get(b"CS", b"ColorSpace")? {
            Object::Name(n) => match n.as_slice() {
                b"G" | b"DeviceGray" | b"CalGray" => 1,
                b"RGB" | b"DeviceRGB" | b"CalRGB" => 3,
                b"CMYK" | b"DeviceCMYK" => 4,
                _ => return None,
            },
            Object::Array(a) if matches!(a.first(), Some(Object::Name(n)) if n == b"I" || n == b"Indexed") => 1,
            _ => return None,
        }
    };
    Some((w * n * bpc).div_ceil(8) * h)
}

fn hex_val(c: u8) -> Option<u8> {
    match c {
        b'0'..=b'9' => Some(c - b'0'),
        b'a'..=b'f' => Some(c - b'a' + 10),
        b'A'..=b'F' => Some(c - b'A' + 10),
        _ => None,
    }
}

fn number(word: &[u8]) -> Option<Object> {
    let s = std::str::from_utf8(word).ok()?;
    let first = *word.first()?;
    if !(first.is_ascii_digit() || matches!(first, b'+' | b'-' | b'.')) {
        return None;
    }
    if !s.contains('.') {
        if let Ok(i) = s.parse::<i64>() {
            return Some(Object::Integer(i));
        }
    }
    // "4." and "-.5" are numbers in PDF; Rust parses both. "--5" (seen in the
    // wild) reads as -5.
    let t = s.trim_start_matches('+');
    let t = if t.starts_with("--") { &t[1..] } else { t };
    t.parse::<f32>().ok().filter(|v| v.is_finite()).map(Object::Real)
}

/// The operations of a content stream. An error when it cannot be read to
/// its end: nothing of it is guessed.
pub fn lex(data: &[u8]) -> Result<Vec<Op>, String> {
    let mut lx = Lexer { data, pos: 0 };
    let mut ops = Vec::new();
    let mut operands = Vec::new();
    let mut start = None;
    loop {
        lx.skip_space();
        let here = lx.pos;
        let Some(tok) = lx.token()? else { break };
        match tok {
            Token::Obj(o) => {
                start.get_or_insert(here);
                operands.push(o);
            }
            Token::Keyword(k) => {
                let s = *start.get_or_insert(here);
                if k == "BI" {
                    let dict = lx.inline_image()?;
                    operands.push(Object::Dictionary(dict));
                }
                ops.push(Op { operator: k, operands: std::mem::take(&mut operands), start: s, end: lx.pos });
                start = None;
            }
            Token::ArrayEnd | Token::DictEnd => return Err(format!("unbalanced bracket at {here}")),
        }
    }
    if !operands.is_empty() {
        return Err("operands without an operator at the end".into());
    }
    Ok(ops)
}

// ── Writing ──────────────────────────────────────────────────────────────────

/// A number as written in a content stream: at most 5 decimals.
pub fn num(v: f64) -> String {
    if !v.is_finite() {
        return "0".into();
    }
    let s = format!("{v:.5}");
    let s = s.trim_end_matches('0').trim_end_matches('.');
    if s == "-0" || s.is_empty() { "0".into() } else { s.to_string() }
}

pub fn hex_string(bytes: &[u8]) -> String {
    let mut s = String::with_capacity(bytes.len() * 2 + 2);
    s.push('<');
    for b in bytes {
        s.push_str(&format!("{b:02X}"));
    }
    s.push('>');
    s
}

/// An operand, written back.
pub fn write_object(out: &mut String, o: &Object) {
    match o {
        Object::Null => out.push_str("null"),
        Object::Boolean(b) => out.push_str(if *b { "true" } else { "false" }),
        Object::Integer(i) => out.push_str(&i.to_string()),
        Object::Real(r) => out.push_str(&num(*r as f64)),
        Object::Name(n) => {
            out.push('/');
            for &c in n {
                if is_regular(c) && c != b'#' && (0x21..0x7F).contains(&c) {
                    out.push(c as char);
                } else {
                    out.push_str(&format!("#{c:02X}"));
                }
            }
        }
        Object::String(s, _) => out.push_str(&hex_string(s)),
        Object::Array(a) => {
            out.push('[');
            for (i, v) in a.iter().enumerate() {
                if i > 0 {
                    out.push(' ');
                }
                write_object(out, v);
            }
            out.push(']');
        }
        Object::Dictionary(d) => {
            out.push_str("<<");
            for (k, v) in d.iter() {
                write_object(out, &Object::Name(k.clone()));
                out.push(' ');
                write_object(out, v);
                out.push(' ');
            }
            out.push_str(">>");
        }
        Object::Reference(r) => out.push_str(&format!("{} {} R", r.0, r.1)),
        Object::Stream(_) => {}
    }
}

/// An operation, written back (not for inline images).
pub fn write_op(operator: &str, operands: &[Object]) -> String {
    let mut s = String::new();
    for o in operands {
        write_object(&mut s, o);
        s.push(' ');
    }
    s.push_str(operator);
    s
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_every_kind_of_operand_with_its_span() {
        let src = b"q 1 0 0 1 72 -.5 cm\n/F1 12 Tf (a\\(b\\)c\\101) Tj <48 65 6C6C6F> Tj [(x) -250 <79>] TJ /Span <</ActualText (Hi)>> BDC EMC Q";
        let ops = lex(src).unwrap();
        let names: Vec<&str> = ops.iter().map(|o| o.operator.as_str()).collect();
        assert_eq!(names, ["q", "cm", "Tf", "Tj", "Tj", "TJ", "BDC", "EMC", "Q"]);
        assert_eq!(&src[ops[1].start..ops[1].end], b"1 0 0 1 72 -.5 cm");
        assert_eq!(ops[3].operands[0], Object::String(b"a(b)cA".to_vec(), StringFormat::Literal));
        assert_eq!(ops[4].operands[0].as_str().unwrap(), b"Hello");
        assert_eq!(ops[5].operands[0].as_array().unwrap().len(), 3);
        assert!(ops[6].operands[1].as_dict().unwrap().has(b"ActualText"));
    }

    #[test]
    fn reads_inline_images_with_filters_and_what_follows() {
        let mut src = b"q 10 0 0 10 0 0 cm BI /W 4 /H 4 /CS /G /BPC 8 /F /AHx ID\n".to_vec();
        src.extend_from_slice(b"00FF00FF00FF00FF00FF00FF00FF00FF>\nEI Q BT /F1 9 Tf (after) Tj ET");
        let ops = lex(&src).unwrap();
        let names: Vec<&str> = ops.iter().map(|o| o.operator.as_str()).collect();
        assert_eq!(names, ["q", "cm", "BI", "Q", "BT", "Tf", "Tj", "ET"]);
        assert!(src[ops[2].start..ops[2].end].ends_with(b"EI"));
        // Binary data that happens to contain "EI" inside, unfiltered: its length is known.
        let mut bin = b"BI /W 2 /H 1 /CS /G /BPC 8 ID ".to_vec();
        bin.extend_from_slice(b"EI");
        bin.extend_from_slice(b" EI (x) Tj");
        let ops = lex(&bin).unwrap();
        assert_eq!(ops.iter().map(|o| o.operator.as_str()).collect::<Vec<_>>(), ["BI", "Tj"]);
    }

    #[test]
    fn refuses_what_it_cannot_read_instead_of_stopping_early() {
        assert!(lex(b"BT (unterminated Tj ET").is_err());
        assert!(lex(b"1 0 0").is_err());
        assert!(lex(b"[1 2 TJ").is_err());
    }

    #[test]
    fn writes_numbers_and_strings_back() {
        assert_eq!(num(1.0), "1");
        assert_eq!(num(-0.000001), "0");
        assert_eq!(num(12.345678), "12.34568");
        assert_eq!(write_op("TJ", &[Object::Array(vec![Object::string_literal("a)"), Object::Real(-250.5)])]), "[<6129> -250.5] TJ");
        assert_eq!(write_op("BDC", &[Object::Name(b"Span".to_vec()), Object::Dictionary(Dictionary::new())]), "/Span <<>> BDC");
    }
}
