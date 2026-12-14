//! Which window gets what: files opened from Explorer (handed over by later
//! processes through the single-instance plugin), tabs torn off or dropped on
//! another window, and requests to bring an already open tab to the front.
//!
//! Each window has an inbox. Rust fills it and tells the window ("inbox"
//! event); the window empties it when it starts and on every event, so
//! nothing is lost while a new window is still loading.

use std::collections::HashMap;

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Role {
    /// A window with tabs.
    Viewer,
    /// Explorer's Print verb: prints the queued files, then closes.
    Print,
}

/// Something a window must do.
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum InboxItem {
    /// Open this file in a new tab (or bring it forward if already open).
    Open { path: String },
    /// Take over a tab from another window, with all its state.
    Adopt { tab: serde_json::Value },
    /// Show this tab, open in this window.
    Focus { tab: String },
}

/// A window's frame on screen, in physical pixels.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

impl Rect {
    pub fn contains(&self, px: f64, py: f64) -> bool {
        px >= self.x && px < self.x + self.w && py >= self.y && py < self.y + self.h
    }
}

#[derive(Debug, Default)]
pub struct Router {
    roles: HashMap<String, Role>,
    /// Viewer windows, most recently focused first.
    recent: Vec<String>,
    inbox: HashMap<String, Vec<InboxItem>>,
    next_id: u32,
}

impl Router {
    pub fn add_window(&mut self, label: &str, role: Role) {
        self.roles.insert(label.to_string(), role);
        if role == Role::Viewer {
            self.recent.retain(|l| l != label);
            self.recent.insert(0, label.to_string());
        }
    }

    pub fn remove_window(&mut self, label: &str) {
        self.roles.remove(label);
        self.recent.retain(|l| l != label);
        self.inbox.remove(label);
    }

    /// Puts `item` in the inbox of viewer window `target`, or, when there is
    /// none (or it closed meanwhile), of a new viewer window registered here.
    /// Returns the window's label and whether the caller must open it.
    pub fn deliver(&mut self, target: Option<&str>, item: InboxItem) -> (String, bool) {
        let (label, new) = match target {
            Some(l) if self.role(l) == Some(Role::Viewer) => (l.to_string(), false),
            _ => {
                let l = self.new_label("w");
                self.add_window(&l, Role::Viewer);
                (l, true)
            }
        };
        self.push(&label, item);
        (label, new)
    }

    pub fn role(&self, label: &str) -> Option<Role> {
        self.roles.get(label).copied()
    }

    pub fn focused(&mut self, label: &str) {
        if self.roles.get(label) == Some(&Role::Viewer) {
            self.recent.retain(|l| l != label);
            self.recent.insert(0, label.to_string());
        }
    }

    /// The window files opened from outside go to: the last one used.
    pub fn target_for_open(&self) -> Option<String> {
        self.recent.first().cloned()
    }

    /// Viewer windows, most recently used first.
    pub fn viewers(&self) -> &[String] {
        &self.recent
    }

    /// A label for a new window.
    pub fn new_label(&mut self, prefix: &str) -> String {
        loop {
            self.next_id += 1;
            let label = format!("{prefix}{}", self.next_id);
            if !self.roles.contains_key(&label) {
                return label;
            }
        }
    }

    pub fn push(&mut self, label: &str, item: InboxItem) {
        self.inbox.entry(label.to_string()).or_default().push(item);
    }

    pub fn take(&mut self, label: &str) -> Vec<InboxItem> {
        self.inbox.remove(label).unwrap_or_default()
    }
}

/// The window under a point where a dragged tab was dropped: the most recently
/// used viewer window (other than the one it comes from) whose frame contains
/// the point. `frames` lists them most recent first.
pub fn window_at(frames: &[(String, Rect)], px: f64, py: f64, exclude: &str) -> Option<String> {
    frames
        .iter()
        .find(|(label, r)| label != exclude && r.contains(px, py))
        .map(|(label, _)| label.clone())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn opens_go_to_the_last_used_viewer_window() {
        let mut r = Router::default();
        assert_eq!(r.target_for_open(), None);
        r.add_window("main", Role::Viewer);
        r.add_window("w1", Role::Viewer);
        r.add_window("print1", Role::Print);
        assert_eq!(r.target_for_open().as_deref(), Some("w1"));
        r.focused("main");
        r.focused("print1"); // a print window never receives files
        assert_eq!(r.target_for_open().as_deref(), Some("main"));
        r.remove_window("main");
        assert_eq!(r.target_for_open().as_deref(), Some("w1"));
    }

    #[test]
    fn inbox_keeps_items_until_the_window_takes_them() {
        let mut r = Router::default();
        r.add_window("w1", Role::Viewer);
        r.push("w1", InboxItem::Open { path: "a.pdf".into() });
        r.push("w1", InboxItem::Focus { tab: "t1".into() });
        assert_eq!(r.take("w1").len(), 2);
        assert!(r.take("w1").is_empty());
        // A closed window's inbox goes with it
        r.push("w1", InboxItem::Open { path: "b.pdf".into() });
        r.remove_window("w1");
        assert!(r.take("w1").is_empty());
    }

    #[test]
    fn a_tab_for_a_window_that_closed_meanwhile_goes_to_a_new_window() {
        let mut r = Router::default();
        let w = r.new_label("w");
        r.add_window(&w, Role::Viewer);
        let item = || InboxItem::Focus { tab: "t".into() };
        assert_eq!(r.deliver(Some(&w), item()), (w.clone(), false));
        r.remove_window(&w);
        let (label, new) = r.deliver(Some(&w), item());
        assert!(new);
        assert_ne!(label, w);
        assert_eq!(r.role(&label), Some(Role::Viewer));
        assert_eq!(r.take(&label).len(), 1);
        // A print window never adopts a tab
        r.add_window("print9", Role::Print);
        assert!(r.deliver(Some("print9"), item()).1);
    }

    #[test]
    fn new_labels_are_unique() {
        let mut r = Router::default();
        let a = r.new_label("w");
        r.add_window(&a, Role::Viewer);
        let b = r.new_label("w");
        assert_ne!(a, b);
    }

    #[test]
    fn a_dropped_tab_goes_to_the_window_under_the_pointer() {
        let frames = vec![
            ("w1".to_string(), Rect { x: 100.0, y: 100.0, w: 800.0, h: 600.0 }),
            ("main".to_string(), Rect { x: 0.0, y: 0.0, w: 1280.0, h: 800.0 }),
        ];
        // Overlapping windows: the most recently used one wins
        assert_eq!(window_at(&frames, 150.0, 120.0, "x").as_deref(), Some("w1"));
        // Never the window the tab comes from
        assert_eq!(window_at(&frames, 150.0, 120.0, "w1").as_deref(), Some("main"));
        assert_eq!(window_at(&frames, 2000.0, 120.0, "x"), None);
    }

    #[test]
    fn inbox_items_serialize_for_the_frontend() {
        let v = serde_json::to_value(InboxItem::Open { path: "a.pdf".into() }).unwrap();
        assert_eq!(v, serde_json::json!({ "kind": "open", "path": "a.pdf" }));
        let v = serde_json::to_value(InboxItem::Focus { tab: "t".into() }).unwrap();
        assert_eq!(v, serde_json::json!({ "kind": "focus", "tab": "t" }));
    }
}
