use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{Manager, WebviewWindow};

pub struct TrayPreference(pub AtomicBool);
impl Default for TrayPreference {
    fn default() -> Self { Self(AtomicBool::new(true)) }
}

#[tauri::command]
pub fn set_close_behavior(window: WebviewWindow, background: bool) {
    if window.label() == "main" {
        window.state::<TrayPreference>().0.store(background, Ordering::SeqCst);
    }
}

// Only the primary window may raise a generic attention signal. Never pass
// private message content, account names or plugin input to the OS.
#[tauri::command]
pub fn desktop_alert(window: WebviewWindow, decision: bool, sound: bool, english: bool) -> Result<(), String> {
    if window.label() != "main" || window.is_focused().unwrap_or(false) { return Ok(()); }
    #[cfg(windows)]
    {
        use windows::{core::HSTRING, Data::Xml::Dom::XmlDocument, UI::Notifications::{ToastNotification, ToastNotificationManager}};
        let text = match (english, decision) {
            (true, true) => "Your companion needs a decision.",
            (true, false) => "You have a new message.",
            (false, true) => "有一件事需要你决定。",
            (false, false) => "伙伴发来了新消息。",
        };
        let audio = if sound { "" } else { r#"<audio silent="true"/>"# };
        let xml = format!(r#"<toast><visual><binding template="ToastGeneric"><text>Echo Companion</text><text>{text}</text></binding></visual>{audio}</toast>"#);
        let show = || -> windows::core::Result<()> {
            let doc = XmlDocument::new()?;
            doc.LoadXml(&HSTRING::from(xml))?;
            let note = ToastNotification::CreateToastNotification(&doc)?;
            // Same AppUserModelID as the installed Start menu shortcut.
            ToastNotificationManager::CreateToastNotifierWithId(&HSTRING::from("app.echo.workbench"))?.Show(&note)
        };
        if show().is_ok() { return Ok(()); }
    }
    window.request_user_attention(Some(tauri::UserAttentionType::Informational)).map_err(|e| e.to_string())
}
