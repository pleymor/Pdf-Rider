mod app_windows;
#[cfg(windows)]
pub mod certsign_win;
mod commands;
mod formats;
mod menu_theme;
pub mod ocr;
pub mod cleanup;
mod open_files;
mod pdf;
mod print_queue;
mod routing;

use std::sync::Mutex;

pub use print_queue::StartupArgs;

pub struct AppState {
    pub startup_args: Mutex<StartupArgs>,
    pub print_queue: Mutex<print_queue::PrintQueue>,
    /// The file each tab holds, across all windows.
    pub open_files: Mutex<open_files::OpenFiles>,
    /// The windows and what each must do.
    pub router: Mutex<routing::Router>,
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let cwd = std::env::current_dir().unwrap_or_default();
    let startup = print_queue::parse_args(std::env::args().skip(1), &cwd); // skip the executable name

    if !startup.should_print {
        // Keep Explorer's print verb pointing at this executable
        commands::shell::refresh_print_verb();
        commands::formats::refresh_open_with();
    }

    let state = AppState {
        print_queue: Mutex::new(print_queue::PrintQueue::new(startup.print_files.clone(), "main")),
        startup_args: Mutex::new(startup),
        open_files: Mutex::new(open_files::OpenFiles::default()),
        router: Mutex::new(routing::Router::default()),
    };
    app_windows::init_main(&state);

    // One process: Explorer starts one per opened or printed file, and each
    // hands its command line to the first (files open as tabs; files to print
    // join the print session).
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(app_windows::on_second_instance))
        .plugin(tauri_plugin_dialog::init())
        .manage(state)
        .on_window_event(app_windows::on_window_event)
        .setup(|_| {
            // Decrypted copies of protected documents a crash left behind. Here, in
            // the first process only: a second one hands its files over and exits
            // before setup, and must not take the copies of open tabs.
            pdf::protect::discard_unlocked(&std::env::temp_dir(), None, &[]);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::certsign::signing_certificates,
            commands::certsign::pfx_certificate,
            commands::certsign::sign_with_certificate,
            commands::certsign::pdf_signatures,
            commands::compress::compress_pdf,
            commands::convert::open_images_dialog,
            commands::convert::image_info,
            commands::convert::images_to_pdf,
            commands::convert::write_image_file,
            commands::convert::existing_files,
            commands::dialog::open_pdf_dialog,
            commands::dialog::open_pdfs_dialog,
            commands::dialog::open_pfx_dialog,
            commands::dialog::open_documents_dialog,
            commands::formats::open_as_pdf,
            commands::formats::open_with_state,
            commands::formats::set_open_with,
            commands::dialog::save_pdf_dialog,
            commands::dialog::pick_directory_dialog,
            commands::ocr::ocr_languages,
            commands::ocr::ocr_page,
            commands::ocr::add_ocr_text,
            commands::ocr::save_text_dialog,
            commands::ocr::write_text_file,
            commands::ocr::open_language_settings,
            commands::cleanup::clean_preview,
            commands::cleanup::clean_page,
            commands::cleanup::write_cleaned_pdf,
            commands::cleanup::drop_clean_session,
            commands::pdf::get_page_count,
            commands::pdf::save_annotated_pdf,
            commands::pdf::flatten_pdf,
            commands::pdf::strip_annotation_streams,
            commands::pdf::read_annotations,
            commands::pdf::list_page_text,
            commands::pdf::modify_pages,
            commands::pdf::assemble_pages,
            commands::pdf::extract_pdf_pages,
            commands::pdf::split_pdf,
            commands::pdf::merge_pdfs,
            commands::pdf::check_merge_input,
            commands::protect::pdf_lock_info,
            commands::protect::unlock_pdf,
            commands::protect::is_owner_password,
            commands::protect::protect_pdf,
            commands::protect::discard_unlocked,
            commands::protect::remove_unlocked,
            commands::redact::redaction_plan,
            commands::redact::apply_redactions,
            commands::print::list_printers,
            commands::print::print_pages,
            commands::print::printer_paper,
            print_queue::take_print_jobs,
            print_queue::finish_print_session,
            app_windows::boot_window,
            app_windows::take_inbox,
            app_windows::claim_file,
            app_windows::release_file,
            app_windows::file_open_elsewhere,
            app_windows::move_tab,
            commands::shell::check_pdf_association,
            commands::shell::register_pdf_handler,
            commands::shell::unregister_pdf_handler,
            commands::shell::register_print_verb,
            commands::shell::open_default_apps_settings,
            commands::shell::open_url,
            commands::shell::show_in_folder,
            commands::rating::store_rating_available,
            commands::rating::request_store_rating,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application")
}
