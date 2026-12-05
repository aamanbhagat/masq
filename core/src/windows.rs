//! Arrange Windows: where each open profile's window goes on the screen the app is on. The app gives the screen's
//! free area (without the menu bar, Dock or taskbar); each profile's runner moves its own window there.
use serde::{Deserialize, Serialize};

/// A place on the screen, in screen points, named as Chromium's `Browser.setWindowBounds` names them.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
pub struct Rect {
    pub left: i64,
    pub top: i64,
    pub width: i64,
    pub height: i64,
}

#[derive(Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Layout {
    /// Rows and columns that share the screen.
    Grid,
    /// One row: each window as tall as the screen.
    SideBySide,
    /// Overlapping, each a step down and to the right of the one before.
    Cascade,
}

/// How far each cascaded window sits from the one before.
const CASCADE_STEP: i64 = 32;

/// `n` places in `area`, the first for the window that should come first (the sync's main window). Tiles touch
/// without gaps, and every window of a grid or row is the same size, so synchronized windows stay alike.
pub fn layout(kind: Layout, n: usize, area: Rect) -> Vec<Rect> {
    if n == 0 {
        return Vec::new();
    }
    let n = n as i64;
    match kind {
        Layout::Grid | Layout::SideBySide => {
            let cols = if kind == Layout::SideBySide { n } else { (n as f64).sqrt().ceil() as i64 };
            let rows = (n + cols - 1) / cols;
            let (w, h) = (area.width / cols, area.height / rows);
            (0..n).map(|i| Rect { left: area.left + (i % cols) * w, top: area.top + (i / cols) * h, width: w, height: h }).collect()
        }
        Layout::Cascade => {
            let (w, h) = (area.width * 3 / 4, area.height * 3 / 4);
            // Steps that fit before a window would run off the screen; then it starts again at the corner.
            let fit = ((area.width - w).min(area.height - h) / CASCADE_STEP + 1).max(1);
            (0..n).map(|i| {
                let k = (i % fit) * CASCADE_STEP;
                Rect { left: area.left + k, top: area.top + k, width: w, height: h }
            }).collect()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const AREA: Rect = Rect { left: 0, top: 25, width: 1512, height: 920 };

    fn inside(r: &Rect, a: &Rect) -> bool {
        r.left >= a.left && r.top >= a.top && r.left + r.width <= a.left + a.width && r.top + r.height <= a.top + a.height
    }

    #[test]
    fn a_grid_shares_the_screen_in_equal_tiles() {
        let got = layout(Layout::Grid, 4, AREA);
        assert_eq!(got, vec![
            Rect { left: 0, top: 25, width: 756, height: 460 },
            Rect { left: 756, top: 25, width: 756, height: 460 },
            Rect { left: 0, top: 485, width: 756, height: 460 },
            Rect { left: 756, top: 485, width: 756, height: 460 },
        ]);
        let five = layout(Layout::Grid, 5, AREA);
        assert_eq!((five.len(), five[2].left, five[3].top), (5, 1008, 485), "five make three columns, two rows");
        assert!(five.iter().all(|r| r.width == five[0].width && r.height == five[0].height && inside(r, &AREA)));
        assert_eq!(layout(Layout::Grid, 1, AREA), vec![AREA], "one window takes the whole screen");
    }

    #[test]
    fn side_by_side_is_one_row_of_full_height_windows() {
        let got = layout(Layout::SideBySide, 3, AREA);
        assert_eq!(got.iter().map(|r| (r.left, r.top, r.width, r.height)).collect::<Vec<_>>(),
                   vec![(0, 25, 504, 920), (504, 25, 504, 920), (1008, 25, 504, 920)]);
    }

    #[test]
    fn a_cascade_steps_down_and_starts_again_before_leaving_the_screen() {
        let got = layout(Layout::Cascade, 12, AREA);
        assert_eq!((got[0].left, got[0].top, got[1].left, got[1].top), (0, 25, 32, 57));
        assert!(got.iter().all(|r| inside(r, &AREA)), "{got:?}");
        assert!(got.iter().skip(1).any(|r| r.left == 0), "wraps to the corner");
        // A screen too small for even one step still places every window.
        let tiny = Rect { left: 0, top: 0, width: 40, height: 40 };
        assert!(layout(Layout::Cascade, 3, tiny).iter().all(|r| r.left == 0 && inside(r, &tiny)));
    }

    #[test]
    fn a_second_screen_left_of_the_main_one_keeps_its_place() {
        let left = Rect { left: -1920, top: 0, width: 1920, height: 1040 };
        assert!(layout(Layout::Grid, 3, left).iter().all(|r| inside(r, &left) && r.left < 0));
        assert!(layout(Layout::Grid, 0, left).is_empty());
    }
}
