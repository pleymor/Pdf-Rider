//! The Microsoft Store rating dialog (#41), for the Store (MSIX) build only.
//!
//! `StoreContext.RequestRateAndReviewAppAsync` shows the Store's own rating
//! and review dialog over the window. It must start on the UI thread, and a
//! desktop app must give it its window first (`IInitializeWithWindow`).
//! When it cannot start, the Store app's review page
//! (`ms-windows-store://review/?PFN=…`) opens instead. The dialog has been
//! seen to spin forever: nothing waits on it on the UI thread, and the wait
//! gives up after `DIALOG_TIMEOUT`.

/// What came of the request, as the frontend sees it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub enum RatingOutcome {
    /// The person sent a rating or a review.
    Rated,
    /// They closed the dialog.
    Canceled,
    /// The dialog could not run: the Store's review page was opened instead.
    OpenedStorePage,
    /// The dialog never finished: the app stopped waiting.
    TimedOut,
}

/// How long the dialog may stay open (writing a review takes a while).
#[cfg(target_os = "windows")]
const DIALOG_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(15 * 60);

/// True only in the Store (MSIX) build: the portable exe and the installer
/// build never ask for a rating.
#[tauri::command]
pub fn store_rating_available() -> bool {
    #[cfg(target_os = "windows")]
    {
        super::shell::is_packaged()
    }
    #[cfg(not(target_os = "windows"))]
    {
        false
    }
}

/// The Store app's review page of a package family.
pub fn review_page_uri(package_family_name: &str) -> String {
    format!("ms-windows-store://review/?PFN={package_family_name}")
}

/// Shows the Store's rating dialog. Refused outside the Store build.
#[tauri::command]
pub async fn request_store_rating(window: tauri::WebviewWindow) -> Result<RatingOutcome, String> {
    if !store_rating_available() {
        return Err("Store ratings are only asked for in the Microsoft Store build".into());
    }
    #[cfg(target_os = "windows")]
    {
        imp::request(window).await
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = window;
        unreachable!("store_rating_available is false off Windows")
    }
}

#[cfg(target_os = "windows")]
mod imp {
    use super::{review_page_uri, RatingOutcome, DIALOG_TIMEOUT};
    use std::time::{Duration, Instant};
    use windows::core::Interface;
    use windows::Services::Store::{StoreContext, StoreRateAndReviewResult, StoreRateAndReviewStatus};
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::Shell::IInitializeWithWindow;
    use windows_future::{AsyncStatus, IAsyncOperation};

    type Op = IAsyncOperation<StoreRateAndReviewResult>;

    /// Starts the dialog on the UI thread, owned by `hwnd`.
    fn start(hwnd: isize) -> windows::core::Result<Op> {
        let ctx = StoreContext::GetDefault()?;
        let init: IInitializeWithWindow = ctx.cast()?;
        unsafe { init.Initialize(HWND(hwnd as *mut _))? };
        ctx.RequestRateAndReviewAppAsync()
    }

    pub async fn request(window: tauri::WebviewWindow) -> Result<RatingOutcome, String> {
        let hwnd = window.hwnd().map_err(|e| e.to_string())?.0 as isize;
        let (tx, rx) = std::sync::mpsc::channel();
        window
            .run_on_main_thread(move || {
                let _ = tx.send(start(hwnd));
            })
            .map_err(|e| e.to_string())?;
        // Waits off the UI thread: the dialog may never finish.
        tauri::async_runtime::spawn_blocking(move || match rx.recv() {
            Ok(Ok(op)) => wait(op),
            _ => open_review_page(),
        })
        .await
        .map_err(|e| e.to_string())?
    }

    fn wait(op: Op) -> Result<RatingOutcome, String> {
        let deadline = Instant::now() + DIALOG_TIMEOUT;
        loop {
            match op.Status().map_err(|e| e.to_string())? {
                AsyncStatus::Started if Instant::now() >= deadline => {
                    let _ = op.Cancel();
                    return Ok(RatingOutcome::TimedOut);
                }
                AsyncStatus::Started => std::thread::sleep(Duration::from_millis(250)),
                AsyncStatus::Completed => {
                    let status = op.GetResults().and_then(|r| r.Status()).map_err(|e| e.to_string())?;
                    return match status {
                        StoreRateAndReviewStatus::Succeeded => Ok(RatingOutcome::Rated),
                        StoreRateAndReviewStatus::CanceledByUser => Ok(RatingOutcome::Canceled),
                        _ => open_review_page(), // network or Store error
                    };
                }
                AsyncStatus::Canceled => return Ok(RatingOutcome::Canceled),
                _ => return open_review_page(),
            }
        }
    }

    fn open_review_page() -> Result<RatingOutcome, String> {
        let pfn = package_family_name().ok_or("No package family name")?;
        std::process::Command::new("explorer.exe")
            .arg(review_page_uri(&pfn))
            .spawn()
            .map_err(|e| e.to_string())?;
        Ok(RatingOutcome::OpenedStorePage)
    }

    fn package_family_name() -> Option<String> {
        #[link(name = "kernel32")]
        extern "system" {
            fn GetCurrentPackageFamilyName(len: *mut u32, name: *mut u16) -> i32;
        }
        let mut len = 0u32;
        unsafe { GetCurrentPackageFamilyName(&mut len, std::ptr::null_mut()) };
        if len == 0 {
            return None;
        }
        let mut buf = vec![0u16; len as usize];
        if unsafe { GetCurrentPackageFamilyName(&mut len, buf.as_mut_ptr()) } != 0 {
            return None;
        }
        Some(String::from_utf16_lossy(&buf[..len.saturating_sub(1) as usize]))
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn the_test_binary_is_not_the_store_build() {
        assert!(!super::store_rating_available());
    }

    #[test]
    fn falls_back_to_the_store_review_page_of_the_package() {
        assert_eq!(
            super::review_page_uri("Pleymor.PDFRider_abc123"),
            "ms-windows-store://review/?PFN=Pleymor.PDFRider_abc123"
        );
    }

    #[test]
    fn outcomes_reach_the_frontend_in_camel_case() {
        let json = |o| serde_json::to_string(&o).unwrap();
        assert_eq!(json(super::RatingOutcome::Rated), "\"rated\"");
        assert_eq!(json(super::RatingOutcome::OpenedStorePage), "\"openedStorePage\"");
        assert_eq!(json(super::RatingOutcome::TimedOut), "\"timedOut\"");
    }
}
