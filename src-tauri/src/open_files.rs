//! "Never open the same file twice": which file each tab holds, across every
//! window of the app, and how two paths are recognized as the same file.
//!
//! A file is identified by its identity on disk (volume serial + 128-bit file
//! id on Windows, so ReFS too; device + inode elsewhere), so the same file reached through
//! another path (other letter case, a mapped drive or UNC path, a link, an
//! 8.3 short name), or renamed/moved on the same volume while open, is still
//! recognized. When the identity cannot be read, the normalized full path is
//! compared instead (case-insensitive on Windows).

use std::path::{Component, Path};

/// Identity of a file on disk: (volume, file id).
pub type FileId = (u64, u128);

/// How a file is recognized: its identity on disk when readable, and its
/// normalized path.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FileKey {
    pub id: Option<FileId>,
    pub path: String,
}

impl FileKey {
    pub fn of(path: &str) -> Self {
        Self { id: file_id(Path::new(path)), path: normalize_path(path) }
    }

    /// Same file: same identity on disk, or (when either identity is
    /// unknown) the same normalized path.
    pub fn same_file(&self, other: &FileKey) -> bool {
        match (self.id, other.id) {
            (Some(a), Some(b)) => a == b || self.path == other.path,
            _ => self.path == other.path,
        }
    }
}

#[cfg(windows)]
fn file_id(path: &Path) -> Option<FileId> {
    use std::os::windows::io::AsRawHandle;
    use winapi::um::fileapi::{GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION, FILE_ID_INFO};
    use winapi::um::minwinbase::FileIdInfo;
    use winapi::um::winbase::GetFileInformationByHandleEx;
    // File::open shares read, write and delete: it never blocks another program.
    let file = std::fs::File::open(path).ok()?;
    let handle = file.as_raw_handle() as _;
    // The 128-bit id: the 64-bit index of ReFS (Dev Drives) is not unique.
    let mut ex: FILE_ID_INFO = unsafe { std::mem::zeroed() };
    let ok = unsafe {
        GetFileInformationByHandleEx(handle, FileIdInfo, &mut ex as *mut _ as _, std::mem::size_of::<FILE_ID_INFO>() as u32)
    };
    let (volume, id) = if ok != 0 {
        (ex.VolumeSerialNumber, u128::from_le_bytes(ex.FileId.Identifier))
    } else {
        let mut info: BY_HANDLE_FILE_INFORMATION = unsafe { std::mem::zeroed() };
        if unsafe { GetFileInformationByHandle(handle, &mut info) } == 0 {
            return None;
        }
        let index = ((info.nFileIndexHigh as u64) << 32) | info.nFileIndexLow as u64;
        (info.dwVolumeSerialNumber as u64, index as u128)
    };
    usable_id(volume, id)
}

/// Some network shares answer 0 (or all ones) for every file: such an id
/// says nothing, the path is compared instead.
#[cfg_attr(not(windows), allow(dead_code))]
fn usable_id(volume: u64, id: u128) -> Option<FileId> {
    if id == 0 || id == u128::MAX || id == u64::MAX as u128 {
        None
    } else {
        Some((volume, id))
    }
}

#[cfg(unix)]
fn file_id(path: &Path) -> Option<FileId> {
    use std::os::unix::fs::MetadataExt;
    let m = std::fs::metadata(path).ok()?;
    Some((m.dev(), m.ino() as u128))
}

#[cfg(not(any(windows, unix)))]
fn file_id(_path: &Path) -> Option<FileId> {
    None
}

/// The full path, links resolved when the file exists, in a form where two
/// spellings of the same path compare equal (case-insensitive on Windows).
pub fn normalize_path(path: &str) -> String {
    let resolved = std::fs::canonicalize(path)
        .map(|p| p.to_string_lossy().into_owned())
        .unwrap_or_else(|_| path.to_string());
    if cfg!(windows) {
        fold_windows_path(&resolved)
    } else {
        lexical(&resolved, '/')
    }
}

/// Windows path comparison form: no `\\?\` prefix, backslashes, `.` and `..`
/// resolved, lower case.
pub fn fold_windows_path(path: &str) -> String {
    let p = path.replace('/', "\\");
    let p = if let Some(rest) = p.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{rest}")
    } else if let Some(rest) = p.strip_prefix(r"\\?\").or_else(|| p.strip_prefix(r"\\.\")) {
        rest.to_string()
    } else {
        p
    };
    // Keep the leading "\\" of a UNC path, collapse the rest.
    let (prefix, rest) = match p.strip_prefix(r"\\") {
        Some(rest) => (r"\\", rest.to_string()),
        None => ("", p.clone()),
    };
    let mut parts: Vec<&str> = Vec::new();
    for seg in rest.split('\\') {
        match seg {
            "" | "." => {}
            ".." => {
                // Never pop the drive or the UNC server/share.
                let floor = if prefix.is_empty() { 1 } else { 2 };
                if parts.len() > floor {
                    parts.pop();
                }
            }
            s => parts.push(s),
        }
    }
    format!("{prefix}{}", parts.join("\\")).to_lowercase()
}

fn lexical(path: &str, sep: char) -> String {
    let mut out: Vec<String> = Vec::new();
    let mut root = String::new();
    for c in Path::new(path).components() {
        match c {
            Component::Prefix(p) => root = p.as_os_str().to_string_lossy().into_owned(),
            Component::RootDir => root.push(sep),
            Component::CurDir => {}
            Component::ParentDir => {
                out.pop();
            }
            Component::Normal(s) => out.push(s.to_string_lossy().into_owned()),
        }
    }
    format!("{root}{}", out.join(&sep.to_string()))
}

/// One open tab and the file it holds.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Claim {
    pub key: FileKey,
    pub window: String,
    pub tab: String,
}

/// Where a file is already open.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenElsewhere {
    pub window: String,
    pub tab: String,
}

/// The files open in every window of the app.
#[derive(Debug, Default)]
pub struct OpenFiles {
    claims: Vec<Claim>,
}

impl OpenFiles {
    /// Records that `tab` of `window` holds the file, unless another tab
    /// already does: then says where it is open.
    pub fn claim(&mut self, key: FileKey, window: &str, tab: &str) -> Result<(), OpenElsewhere> {
        if let Some(c) = self.claims.iter().find(|c| c.tab != tab && c.key.same_file(&key)) {
            return Err(OpenElsewhere { window: c.window.clone(), tab: c.tab.clone() });
        }
        self.claims.retain(|c| c.tab != tab);
        self.claims.push(Claim { key, window: window.to_string(), tab: tab.to_string() });
        Ok(())
    }

    /// Where the file is open, other than in `except_tab`.
    pub fn find(&self, key: &FileKey, except_tab: &str) -> Option<OpenElsewhere> {
        self.claims
            .iter()
            .find(|c| c.tab != except_tab && c.key.same_file(key))
            .map(|c| OpenElsewhere { window: c.window.clone(), tab: c.tab.clone() })
    }

    pub fn release(&mut self, tab: &str) {
        self.claims.retain(|c| c.tab != tab);
    }

    /// A window closed: its tabs no longer hold anything. Returns those tabs.
    pub fn release_window(&mut self, window: &str) -> Vec<String> {
        let tabs = self.claims.iter().filter(|c| c.window == window).map(|c| c.tab.clone()).collect();
        self.claims.retain(|c| c.window != window);
        tabs
    }

    /// A tab moved to another window, with its file.
    pub fn move_tab(&mut self, tab: &str, window: &str) {
        for c in self.claims.iter_mut().filter(|c| c.tab == tab) {
            c.window = window.to_string();
        }
    }

    pub fn window_of(&self, tab: &str) -> Option<&str> {
        self.claims.iter().find(|c| c.tab == tab).map(|c| c.window.as_str())
    }

    pub fn len(&self) -> usize {
        self.claims.len()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn tmpdir(name: &str) -> std::path::PathBuf {
        let d = std::env::temp_dir().join(format!("pdf-rider-open-files-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn windows_paths_fold_case_separators_and_dots() {
        let a = fold_windows_path(r"C:\Users\Me\Docs\Report.PDF");
        assert_eq!(a, r"c:\users\me\docs\report.pdf");
        assert_eq!(fold_windows_path("c:/users/me/docs/./report.pdf"), a);
        assert_eq!(fold_windows_path(r"C:\Users\Me\Other\..\Docs\report.pdf"), a);
        assert_eq!(fold_windows_path(r"\\?\C:\Users\Me\Docs\report.pdf"), a);
        assert_eq!(fold_windows_path(r"C:\Users\\Me\Docs\report.pdf"), a);
        // ".." never climbs above the drive or the UNC share
        assert_eq!(fold_windows_path(r"C:\..\..\x.pdf"), r"c:\x.pdf");
        assert_eq!(fold_windows_path(r"\\?\UNC\Server\Share\A.pdf"), r"\\server\share\a.pdf");
        assert_eq!(fold_windows_path(r"\\server\share\..\a.pdf"), r"\\server\share\a.pdf");
    }

    #[test]
    fn device_path_prefix_folds_away() {
        assert_eq!(fold_windows_path(r"\\.\C:\Docs\a.pdf"), r"c:\docs\a.pdf");
    }

    /// A share answering 0 for every file must not make two files "the same".
    #[test]
    fn an_empty_file_id_is_unknown() {
        assert_eq!(usable_id(7, 0), None);
        assert_eq!(usable_id(7, u64::MAX as u128), None);
        assert_eq!(usable_id(7, u128::MAX), None);
        assert_eq!(usable_id(7, 42), Some((7, 42)));
        let a = FileKey { id: usable_id(7, 0), path: r"x:\a.pdf".into() };
        let b = FileKey { id: usable_id(7, 0), path: r"x:\b.pdf".into() };
        assert!(!a.same_file(&b));
    }

    #[test]
    fn same_file_through_other_spellings_of_its_path() {
        let d = tmpdir("spell");
        fs::create_dir_all(d.join("sub")).unwrap();
        let f = d.join("doc.pdf");
        fs::write(&f, b"%PDF-1.4").unwrap();
        let a = FileKey::of(&f.to_string_lossy());
        let b = FileKey::of(&d.join("sub").join("..").join(".").join("doc.pdf").to_string_lossy());
        assert!(a.id.is_some());
        assert!(a.same_file(&b));
        if cfg!(windows) {
            let upper = FileKey::of(&f.to_string_lossy().to_uppercase());
            assert!(a.same_file(&upper));
        }
        let other = d.join("other.pdf");
        fs::write(&other, b"%PDF-1.4").unwrap();
        assert!(!a.same_file(&FileKey::of(&other.to_string_lossy())));
    }

    #[test]
    fn same_file_through_a_hard_link_and_after_a_rename() {
        let d = tmpdir("ident");
        let f = d.join("doc.pdf");
        fs::write(&f, b"%PDF-1.4").unwrap();
        let before = FileKey::of(&f.to_string_lossy());
        let link = d.join("link.pdf");
        fs::hard_link(&f, &link).unwrap();
        assert!(before.same_file(&FileKey::of(&link.to_string_lossy())));
        let moved = d.join("renamed.pdf");
        fs::rename(&f, &moved).unwrap();
        assert!(before.same_file(&FileKey::of(&moved.to_string_lossy())));
    }

    #[test]
    fn missing_files_compare_by_path() {
        let d = tmpdir("missing");
        let a = FileKey::of(&d.join("gone.pdf").to_string_lossy());
        assert!(a.id.is_none());
        assert!(a.same_file(&FileKey::of(&d.join(".").join("gone.pdf").to_string_lossy())));
        assert!(!a.same_file(&FileKey::of(&d.join("other.pdf").to_string_lossy())));
    }

    fn key(id: u64, path: &str) -> FileKey {
        FileKey { id: Some((1, id.into())), path: path.into() }
    }

    #[test]
    fn a_file_is_claimed_by_one_tab_across_windows() {
        let mut r = OpenFiles::default();
        assert_eq!(r.claim(key(1, "a"), "main", "t1"), Ok(()));
        assert_eq!(r.claim(key(2, "b"), "w1", "t2"), Ok(()));
        // Same file from another window, or through another path: open elsewhere
        let dup = r.claim(key(1, "other-spelling"), "w1", "t3");
        assert_eq!(dup, Err(OpenElsewhere { window: "main".into(), tab: "t1".into() }));
        // The same tab re-claiming (reload, save) is fine
        assert_eq!(r.claim(key(1, "a"), "main", "t1"), Ok(()));
        assert_eq!(r.len(), 2);
        r.release("t1");
        assert_eq!(r.claim(key(1, "a"), "w1", "t3"), Ok(()));
    }

    #[test]
    fn a_moved_tab_keeps_its_file_and_a_closed_window_releases_all() {
        let mut r = OpenFiles::default();
        r.claim(key(1, "a"), "main", "t1").unwrap();
        r.claim(key(2, "b"), "main", "t2").unwrap();
        r.move_tab("t2", "w1");
        assert_eq!(r.window_of("t2"), Some("w1"));
        assert_eq!(r.find(&key(2, "b"), "tx"), Some(OpenElsewhere { window: "w1".into(), tab: "t2".into() }));
        assert_eq!(r.release_window("main"), vec!["t1".to_string()], "the tabs it held, the moved one not");
        assert_eq!(r.find(&key(1, "a"), "tx"), None);
        assert!(r.find(&key(2, "b"), "tx").is_some());
    }

    #[test]
    fn save_as_target_open_in_another_tab_is_found() {
        let mut r = OpenFiles::default();
        r.claim(key(1, "a"), "main", "t1").unwrap();
        r.claim(key(2, "b"), "w1", "t2").unwrap();
        assert!(r.find(&key(2, "b"), "t1").is_some()); // t1 saving onto b: refused
        assert!(r.find(&key(1, "a"), "t1").is_none()); // t1 saving onto itself: fine
    }
}
