//! A small ZIP reader for comic archives (CBZ): the central directory, then
//! each entry, stored or deflated (flate2, already built for lopdf), its CRC
//! checked. Enough for the archives comics come in; ZIP64, encryption and
//! other compression methods are refused with a reason.

use std::io::Read;

/// An entry of the archive: its name and where its data is.
#[derive(Debug, Clone)]
pub struct Entry {
    pub name: String,
    method: u16,
    flags: u16,
    crc: u32,
    compressed: u64,
    size: u64,
    local_offset: u64,
}

impl Entry {
    /// A folder, not a file.
    pub fn is_dir(&self) -> bool {
        self.name.ends_with('/')
    }
}

/// Largest entry read (decompressed): a page image this big is not a comic page.
pub const MAX_ENTRY: u64 = 512 * 1024 * 1024;

/// Why an archive or an entry could not be read.
#[derive(Debug, PartialEq, Eq)]
pub enum ZipError {
    /// Not a ZIP archive, or cut short / damaged.
    Damaged,
    /// Protected with a password.
    Encrypted,
    /// A compression method or a ZIP64 archive this reader does not handle.
    Unsupported,
}

fn u16_at(d: &[u8], at: usize) -> Result<u16, ZipError> {
    d.get(at..at + 2).map(|b| u16::from_le_bytes([b[0], b[1]])).ok_or(ZipError::Damaged)
}

fn u32_at(d: &[u8], at: usize) -> Result<u32, ZipError> {
    d.get(at..at + 4).map(|b| u32::from_le_bytes([b[0], b[1], b[2], b[3]])).ok_or(ZipError::Damaged)
}

const EOCD: u32 = 0x0605_4b50;
const CENTRAL: u32 = 0x0201_4b50;
const LOCAL: u32 = 0x0403_4b50;

/// The entries of the ZIP archive `data`, in the order of its directory.
pub fn entries(data: &[u8]) -> Result<Vec<Entry>, ZipError> {
    // The end of central directory record: 22 bytes, then a comment of up to 64 KiB.
    if data.len() < 22 {
        return Err(ZipError::Damaged);
    }
    let lowest = data.len().saturating_sub(22 + 0xffff);
    let eocd = (lowest..=data.len() - 22)
        .rev()
        .find(|&i| u32_at(data, i) == Ok(EOCD) && i + 22 + u16_at(data, i + 20).unwrap_or(0) as usize <= data.len())
        .ok_or(ZipError::Damaged)?;
    let count = u16_at(data, eocd + 10)? as usize;
    let cd_size = u32_at(data, eocd + 12)?;
    let cd_offset = u32_at(data, eocd + 16)?;
    if count == 0xffff || cd_size == u32::MAX || cd_offset == u32::MAX {
        return Err(ZipError::Unsupported); // ZIP64
    }
    let mut at = cd_offset as usize;
    let cd_end = at.checked_add(cd_size as usize).ok_or(ZipError::Damaged)?;
    if cd_end > eocd {
        return Err(ZipError::Damaged);
    }
    let mut out = Vec::with_capacity(count);
    for _ in 0..count {
        if u32_at(data, at)? != CENTRAL {
            return Err(ZipError::Damaged);
        }
        let flags = u16_at(data, at + 8)?;
        let method = u16_at(data, at + 10)?;
        let crc = u32_at(data, at + 16)?;
        let compressed = u32_at(data, at + 20)? as u64;
        let size = u32_at(data, at + 24)? as u64;
        let name_len = u16_at(data, at + 28)? as usize;
        let extra_len = u16_at(data, at + 30)? as usize;
        let comment_len = u16_at(data, at + 32)? as usize;
        let local_offset = u32_at(data, at + 42)? as u64;
        let raw = data.get(at + 46..at + 46 + name_len).ok_or(ZipError::Damaged)?;
        // Bit 11: UTF-8; otherwise CP437, read as UTF-8 too (comic page names are ASCII).
        let name = String::from_utf8_lossy(raw).replace('\\', "/");
        if compressed == u32::MAX as u64 || size == u32::MAX as u64 || local_offset == u32::MAX as u64 {
            return Err(ZipError::Unsupported); // ZIP64
        }
        out.push(Entry { name, method, flags, crc, compressed, size, local_offset });
        at += 46 + name_len + extra_len + comment_len;
    }
    Ok(out)
}

/// The content of `entry` of the archive `data`.
pub fn read(data: &[u8], entry: &Entry) -> Result<Vec<u8>, ZipError> {
    if entry.flags & 1 != 0 {
        return Err(ZipError::Encrypted);
    }
    if entry.size > MAX_ENTRY {
        return Err(ZipError::Unsupported);
    }
    let at = entry.local_offset as usize;
    if u32_at(data, at)? != LOCAL {
        return Err(ZipError::Damaged);
    }
    let start = at + 30 + u16_at(data, at + 26)? as usize + u16_at(data, at + 28)? as usize;
    let raw = data.get(start..start + entry.compressed as usize).ok_or(ZipError::Damaged)?;
    let content = match entry.method {
        0 => raw.to_vec(),
        8 => {
            let mut out = Vec::with_capacity(entry.size as usize);
            flate2::read::DeflateDecoder::new(raw)
                .take(entry.size + 1)
                .read_to_end(&mut out)
                .map_err(|_| ZipError::Damaged)?;
            out
        }
        _ => return Err(ZipError::Unsupported),
    };
    let mut crc = flate2::Crc::new();
    crc.update(&content);
    if content.len() as u64 != entry.size || crc.sum() != entry.crc {
        return Err(ZipError::Damaged);
    }
    Ok(content)
}

#[cfg(test)]
pub mod tests {
    use super::*;
    use std::io::Write;

    /// A ZIP archive of `files` (name, content, deflated?), written here
    /// independently of the reader.
    pub fn build_zip(files: &[(&str, &[u8], bool)]) -> Vec<u8> {
        build_zip_with(files, 0)
    }

    pub fn build_zip_with(files: &[(&str, &[u8], bool)], flags: u16) -> Vec<u8> {
        let mut out = Vec::new();
        let mut central = Vec::new();
        for (name, content, deflate) in files {
            let mut crc = flate2::Crc::new();
            crc.update(content);
            let data = if *deflate {
                let mut e = flate2::write::DeflateEncoder::new(Vec::new(), flate2::Compression::default());
                e.write_all(content).unwrap();
                e.finish().unwrap()
            } else {
                content.to_vec()
            };
            let method: u16 = if *deflate { 8 } else { 0 };
            let offset = out.len() as u32;
            let mut local = Vec::new();
            local.extend_from_slice(&0x04034b50u32.to_le_bytes());
            local.extend_from_slice(&20u16.to_le_bytes());
            local.extend_from_slice(&flags.to_le_bytes());
            local.extend_from_slice(&method.to_le_bytes());
            local.extend_from_slice(&[0, 0, 0, 0]); // time, date
            local.extend_from_slice(&crc.sum().to_le_bytes());
            local.extend_from_slice(&(data.len() as u32).to_le_bytes());
            local.extend_from_slice(&(content.len() as u32).to_le_bytes());
            local.extend_from_slice(&(name.len() as u16).to_le_bytes());
            local.extend_from_slice(&0u16.to_le_bytes());
            local.extend_from_slice(name.as_bytes());
            out.extend_from_slice(&local);
            out.extend_from_slice(&data);

            central.extend_from_slice(&0x02014b50u32.to_le_bytes());
            central.extend_from_slice(&20u16.to_le_bytes());
            central.extend_from_slice(&20u16.to_le_bytes());
            central.extend_from_slice(&flags.to_le_bytes());
            central.extend_from_slice(&method.to_le_bytes());
            central.extend_from_slice(&[0, 0, 0, 0]);
            central.extend_from_slice(&crc.sum().to_le_bytes());
            central.extend_from_slice(&(data.len() as u32).to_le_bytes());
            central.extend_from_slice(&(content.len() as u32).to_le_bytes());
            central.extend_from_slice(&(name.len() as u16).to_le_bytes());
            central.extend_from_slice(&[0; 2 + 2 + 2 + 2 + 4]); // extra, comment, disk, int attr, ext attr
            central.extend_from_slice(&offset.to_le_bytes());
            central.extend_from_slice(name.as_bytes());
        }
        let cd_offset = out.len() as u32;
        out.extend_from_slice(&central);
        out.extend_from_slice(&0x06054b50u32.to_le_bytes());
        out.extend_from_slice(&[0; 4]);
        out.extend_from_slice(&(files.len() as u16).to_le_bytes());
        out.extend_from_slice(&(files.len() as u16).to_le_bytes());
        out.extend_from_slice(&(central.len() as u32).to_le_bytes());
        out.extend_from_slice(&cd_offset.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out
    }

    #[test]
    fn reads_stored_and_deflated_entries() {
        let big = b"page ".repeat(1000);
        let zip = build_zip(&[("a.txt", b"hello", false), ("dir/", b"", false), ("dir/b.txt", &big, true)]);
        let list = entries(&zip).unwrap();
        let names: Vec<&str> = list.iter().map(|e| e.name.as_str()).collect();
        assert_eq!(names, ["a.txt", "dir/", "dir/b.txt"]);
        assert!(list[1].is_dir());
        assert_eq!(read(&zip, &list[0]).unwrap(), b"hello");
        assert_eq!(read(&zip, &list[2]).unwrap(), big);
    }

    #[test]
    fn finds_the_directory_after_a_comment() {
        let mut zip = build_zip(&[("a.txt", b"hello", false)]);
        let n = zip.len();
        zip[n - 2..].copy_from_slice(&7u16.to_le_bytes());
        zip.extend_from_slice(b"comment");
        assert_eq!(entries(&zip).unwrap().len(), 1);
    }

    #[test]
    fn a_damaged_archive_says_so() {
        assert_eq!(entries(b"not a zip at all").unwrap_err(), ZipError::Damaged);
        let zip = build_zip(&[("a.txt", b"hello hello hello", true)]);
        // Cut short: the directory is gone
        assert_eq!(entries(&zip[..zip.len() / 2]).unwrap_err(), ZipError::Damaged);
        // An entry whose bytes changed fails its CRC
        let mut bad = zip.clone();
        bad[30 + 5] ^= 0xff;
        let list = entries(&bad).unwrap();
        assert_eq!(read(&bad, &list[0]).unwrap_err(), ZipError::Damaged);
    }

    #[test]
    fn a_password_protected_archive_is_refused() {
        let zip = build_zip_with(&[("a.jpg", b"secret", false)], 1);
        let list = entries(&zip).unwrap();
        assert_eq!(read(&zip, &list[0]).unwrap_err(), ZipError::Encrypted);
    }

    #[test]
    fn other_compression_methods_are_refused() {
        let mut zip = build_zip(&[("a.txt", b"hello", false)]);
        // Method 14 (LZMA) in the local header and the directory
        zip[8] = 14;
        let cd = zip.windows(4).position(|w| w == 0x02014b50u32.to_le_bytes()).unwrap();
        zip[cd + 10] = 14;
        let list = entries(&zip).unwrap();
        assert_eq!(read(&zip, &list[0]).unwrap_err(), ZipError::Unsupported);
    }
}
