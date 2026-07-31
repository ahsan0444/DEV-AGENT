---
name: DevAgent Professional
colors:
  surface: '#131315'
  surface-dim: '#131315'
  surface-bright: '#39393b'
  surface-container-lowest: '#0e0e10'
  surface-container-low: '#1c1b1d'
  surface-container: '#201f22'
  surface-container-high: '#2a2a2c'
  surface-container-highest: '#353437'
  on-surface: '#e5e1e4'
  on-surface-variant: '#c7c4d7'
  inverse-surface: '#e5e1e4'
  inverse-on-surface: '#313032'
  outline: '#908fa0'
  outline-variant: '#464554'
  surface-tint: '#c0c1ff'
  primary: '#c0c1ff'
  on-primary: '#1000a9'
  primary-container: '#8083ff'
  on-primary-container: '#0d0096'
  inverse-primary: '#494bd6'
  secondary: '#c8c6c9'
  on-secondary: '#303033'
  secondary-container: '#47464a'
  on-secondary-container: '#b6b4b8'
  tertiary: '#ffb783'
  on-tertiary: '#4f2500'
  tertiary-container: '#d97721'
  on-tertiary-container: '#452000'
  error: '#ffb4ab'
  on-error: '#690005'
  error-container: '#93000a'
  on-error-container: '#ffdad6'
  primary-fixed: '#e1e0ff'
  primary-fixed-dim: '#c0c1ff'
  on-primary-fixed: '#07006c'
  on-primary-fixed-variant: '#2f2ebe'
  secondary-fixed: '#e4e1e5'
  secondary-fixed-dim: '#c8c6c9'
  on-secondary-fixed: '#1b1b1e'
  on-secondary-fixed-variant: '#47464a'
  tertiary-fixed: '#ffdcc5'
  tertiary-fixed-dim: '#ffb783'
  on-tertiary-fixed: '#301400'
  on-tertiary-fixed-variant: '#703700'
  background: '#131315'
  on-background: '#e5e1e4'
  surface-variant: '#353437'
typography:
  h1:
    fontFamily: Inter
    fontSize: 30px
    fontWeight: '600'
    lineHeight: 36px
    letterSpacing: -0.02em
  h2:
    fontFamily: Inter
    fontSize: 24px
    fontWeight: '600'
    lineHeight: 32px
    letterSpacing: -0.02em
  h3:
    fontFamily: Inter
    fontSize: 18px
    fontWeight: '600'
    lineHeight: 28px
    letterSpacing: -0.01em
  body:
    fontFamily: Inter
    fontSize: 14px
    fontWeight: '400'
    lineHeight: 20px
  body-sm:
    fontFamily: Inter
    fontSize: 13px
    fontWeight: '400'
    lineHeight: 18px
  mono-data:
    fontFamily: JetBrains Mono
    fontSize: 13px
    fontWeight: '500'
    lineHeight: 16px
  label:
    fontFamily: Inter
    fontSize: 12px
    fontWeight: '500'
    lineHeight: 16px
rounded:
  sm: 0.125rem
  DEFAULT: 0.25rem
  md: 0.375rem
  lg: 0.5rem
  xl: 0.75rem
  full: 9999px
spacing:
  unit: 4px
  container-padding: 24px
  gutter: 16px
  sidebar-width: 240px
  sidebar-collapsed: 64px
---

## Brand & Style

The design system is engineered for high-performance developer tools, prioritizing utility, density, and technical precision. It draws from **Modern Minimalist** and **Geist-inspired** aesthetics, focusing on a "UI-as-a-tool" philosophy where the interface recedes to let the data and code take center stage.

The emotional response should be one of "calm productivity"—reliable, fast, and authoritative. The interface uses a dark-first color strategy with high-contrast functional elements. Visual hierarchy is established through structural lines rather than heavy shadows or vibrant fills.

## Colors

This design system utilizes a sophisticated grayscale palette with a singular Indigo accent.

- **Backgrounds**: The canvas is a deep obsidian (`#09090b`). Surface containers and card backgrounds remain the same hex as the background to maintain a "flat-layered" look.
- **Borders**: Separation is achieved strictly through 1px solid borders. Use `#27272a` for subtle divisions and `#3f3f46` for interactive element outlines.
- **Accents**: Indigo (`#6366f1`) is reserved exclusively for primary actions, active navigation states, and focus rings.
- **Status**: Semantic colors are used sparingly for badges, logs, and health indicators.

## Typography

The typography system uses a dual-font approach to distinguish between interface controls and technical data.

- **UI Text**: Inter is the primary typeface. It should be set with tight tracking (`-0.01em` to `-0.02em`) on headings to maintain the professional, engineered look.
- **Data & Metrics**: JetBrains Mono is used for all "output" or "status" data, including timestamps, IDs, git hashes, and durations. This provides immediate visual cues that the information is system-generated.
- **Hierarchy**: Use 14px as the standard body size for optimal density. Use 13px for sidebar items and secondary metadata.

## Layout & Spacing

The layout is built on a high-density grid.

- **Sidebar**: A persistent left-hand navigation. It supports a full state (240px) and a collapsed icon-rail state (64px).
- **Content Area**: Fluid width with a max-width container of 1440px for dashboard views. Use a 12-column grid for complex layouts.
- **Padding**: Standard component padding follows a 4px scale. Dashboard cards should use 24px internal padding for a "spacious but professional" feel.
- **Density**: In data-heavy tables or lists, reduce vertical padding to 8px to maximize information density.

## Elevation & Depth

This design system avoids traditional drop shadows in favor of **Tonal Borders** and **Micro-shadows**.

- **Level 0 (Base)**: `#09090b` background.
- **Level 1 (Cards/Modals)**: Still `#09090b`, but defined by a `1px solid #27272a` border.
- **Interactive State**: On hover, cards should translate -2px on the Y-axis and gain a subtle, diffused shadow (`0 10px 15px -3px rgba(0, 0, 0, 0.5)`).
- **Glassmorphism**: Use backdrop-blur (12px) only for the Command Palette (⌘K) and dropdown menus to provide context without losing focus.

## Shapes

The shape language is disciplined and geometric.

- **Elements**: Buttons, inputs, and small components use a 6px radius (`rounded-md`).
- **Containers**: Cards and large surface areas use an 8px radius (`rounded-lg`).
- **Selection**: Active states in the sidebar or segmented controls use a 4px radius to sit cleanly within their parent containers.

## Components

- **Buttons**:
  - *Primary*: Indigo background, white text.
  - *Secondary*: Transparent background, 1px `#27272a` border, white text.
- **Segmented Controls**: Used for toggling views (e.g., "List" vs "Board"). Features a dark track with a slightly lighter grey (`#27272a`) sliding indicator.
- **Input Fields**: Minimal styling. Dark background, 1px border. Focus state must show a 2px Indigo ring with 0px offset.
- **Command Palette (⌘K)**: A centered modal with a 12px backdrop blur. Search input is borderless at the top, followed by a list of actionable items with keyboard shortcuts displayed in `mono-data` typography.
- **Toast Notifications**: Positioned in the bottom-right. Use a 1px border colored by status (e.g., a green left-border for Success) but keep the body background near-black.
- **Sidebar**: The active item should be indicated by a subtle grey background fill (`#18181b`) and a 2px indigo vertical "pill" on the far left.
