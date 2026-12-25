fn main() {
    // Declare the app's commands here so they are deny-by-default: a
    // command is callable only when a capability grants its permission.
    // Each Phase 3 command is added to this list and to the capability.
    let attributes = tauri_build::Attributes::new()
        .capabilities_path_pattern("./src/tauri/capabilities/**/*")
        .windows_attributes(
            tauri_build::WindowsAttributes::new().window_icon_path("src/tauri/icons/icon.ico"),
        )
        .app_manifest(tauri_build::AppManifest::new().commands(&[
            "settings_get",
            "settings_set",
            "settings_get_all",
            "bridge_ready",
            "document_undo",
            "document_redo",
            "view_writing",
            "view_source",
            "element_change_type",
            "element_format",
            "file_new",
            "file_save",
            "file_save_as",
            "file_export_html",
            "file_set_unsaved_changes",
            "file_get_recent_files",
            "file_load_path",
            "file_load_relative",
            "url_open",
            "image_browse",
            "image_rename",
            "image_paste",
            "image_paste_clipboard",
            "image_delete",
            "media_browse",
            "script_browse",
            "path_to_relative",
            "window_minimum",
            "dialog_confirm",
            "app_reload",
            "web_contents_reply",
            "context_menu",
            "document_changed",
            "document_answer",
            "document_title_changed",
            "style_editor_open",
            "style_editor_load",
            "style_editor_close",
            "style_editor_ready",
            "style_editor_changed",
            "scripts_permissions",
            "scripts_decide",
            "scripts_scrub",
            "mermaid_draw",
            "mermaid_renderer_ready",
            "mermaid_drawn",
        ]));
    tauri_build::try_build(attributes).expect("failed to run tauri-build");
}
