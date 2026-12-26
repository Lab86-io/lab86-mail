#if os(iOS)
import CoreText
import SwiftUI
import UIKit

/// The colors of the widget: the same paper, ink, and accent as the app, from
/// the same OKLCH numbers (ThemeStore, Surface.swift).
struct WidgetInk {
    let paper: Color
    let ink: Color
    let soft: Color
    let line: Color
    let accent: Color
    let onAccent: Color
    let tint: Color
    let late: Color
    let bill: Color

    init(_ palette: WidgetPalette, dark: Bool) {
        let hue = palette.paperHue
        let accentChroma = palette.accentChroma
        if dark {
            paper = Self.oklch(0.145 + palette.tint * 0.08 + 0.033 * min(1, palette.depth), 0.006 + palette.tint * 0.036, hue)
            ink = Self.oklch(0.95, 0.008, hue)
            soft = Self.oklch(0.76, 0.014, hue)
            line = Self.oklch(0.95, 0.008, hue).opacity(0.16)
            accent = Self.oklch(0.78, accentChroma * 0.78, palette.accentHue)
            onAccent = Self.oklch(0.2, 0.02, palette.accentHue)
            tint = Self.oklch(0.78, accentChroma * 0.78, palette.accentHue).opacity(0.18)
            late = Self.oklch(0.79, 0.11, 35)
            bill = Self.oklch(0.76, palette.billChroma, palette.billHue)
        } else {
            paper = Self.oklch(0.977 - palette.tint * 0.012, 0.005 + palette.tint * 0.022, hue)
            ink = Self.oklch(0.23, 0.016, hue)
            soft = Self.oklch(0.45, 0.018, hue)
            line = Self.oklch(0.23, 0.016, hue).opacity(0.12)
            accent = Self.oklch(0.43, accentChroma, palette.accentHue)
            onAccent = Self.oklch(0.985, 0.006, palette.accentHue)
            tint = Self.oklch(0.43, accentChroma, palette.accentHue).opacity(0.11)
            late = Self.oklch(0.47, 0.15, 32)
            bill = Self.oklch(0.63, palette.billChroma * 1.1, palette.billHue)
        }
    }

    static func oklch(_ l: Double, _ c: Double, _ h: Double) -> Color {
        let parts = srgb(l, c, h)
        return Color(.sRGB, red: parts.red, green: parts.green, blue: parts.blue)
    }

    static func srgb(_ l: Double, _ c: Double, _ h: Double) -> (red: Double, green: Double, blue: Double) {
        let a = c * cos(h * .pi / 180), b = c * sin(h * .pi / 180)
        let l3 = pow(l + 0.3963377774 * a + 0.2158037573 * b, 3)
        let m3 = pow(l - 0.1055613458 * a - 0.0638541728 * b, 3)
        let s3 = pow(l - 0.0894841775 * a - 1.2914855480 * b, 3)
        func gamma(_ value: Double) -> Double {
            let v = min(max(value, 0), 1)
            return v <= 0.0031308 ? v * 12.92 : 1.055 * pow(v, 1 / 2.4) - 0.055
        }
        return (
            gamma(4.0767416621 * l3 - 3.3077115913 * m3 + 0.2309699292 * s3),
            gamma(-1.2684380046 * l3 + 2.6097574011 * m3 - 0.3413193965 * s3),
            gamma(-0.0041960863 * l3 - 0.7034186147 * m3 + 1.7076147010 * s3)
        )
    }
}

/// Fraunces for people and headings, Geist for the rest, as in the app. The
/// extension has its own copy of the font files and registers them once.
struct WidgetType {
    let palette: WidgetPalette

    init(_ palette: WidgetPalette) {
        self.palette = palette
        _ = Self.registered
    }

    func name(_ size: CGFloat, relativeTo style: Font.TextStyle = .headline) -> Font {
        switch palette.display {
        case "sans": .custom("Geist-SemiBold", size: size, relativeTo: style)
        case "rounded": .system(style, design: .rounded, weight: .semibold)
        default: .custom("Fraunces-SemiBold", size: size, relativeTo: style)
        }
    }

    func heading(_ size: CGFloat) -> Font {
        palette.display == "serif"
            ? .custom("Fraunces-SemiBoldItalic", size: size, relativeTo: .footnote)
            : name(size, relativeTo: .footnote)
    }

    func body(_ size: CGFloat, relativeTo style: Font.TextStyle = .subheadline) -> Font {
        .custom("Geist-Regular", size: size, relativeTo: style)
    }

    func strong(_ size: CGFloat, relativeTo style: Font.TextStyle = .footnote) -> Font {
        .custom("Geist-SemiBold", size: size, relativeTo: style)
    }

    private static let registered: Void = {
        for name in ["Fraunces-SemiBold", "Fraunces-SemiBoldItalic", "Geist-Regular", "Geist-SemiBold"]
        where UIFont(name: name, size: 12) == nil {
            guard let url = Bundle.main.url(forResource: name, withExtension: "ttf") else { continue }
            CTFontManagerRegisterFontsForURL(url as CFURL, .process, nil)
        }
    }()
}

/// The companion, at rest or after it landed. The shape is a copy of
/// components/companion/bird.ts, which is the one place that draws it. A widget
/// cannot animate on its own, so only the still poses are here.
struct WidgetBird: View {
    enum Pose { case rest, done }

    var pose: Pose = .rest
    let ink: WidgetInk
    var dark = false
    /// One color, for the Lock Screen and the tinted Home Screen.
    var single = false

    var body: some View {
        Canvas { context, size in
            let scale = min(size.width / 66, size.height / 64)
            context.translateBy(x: (size.width - 66 * scale) / 2, y: (size.height - 64 * scale) / 2)
            context.scaleBy(x: scale, y: scale)
            let coat = single ? GraphicsContext.Shading.color(.primary) : .color(ink.accent)
            let down = single ? GraphicsContext.Shading.color(.primary.opacity(0.28)) : .color(dark ? Color(white: 0.93) : .white)
            let eye = single ? GraphicsContext.Shading.color(.primary) : .color(dark ? Color(white: 0.09) : ink.ink)
            let bill = single ? coat : .color(ink.bill)
            if pose == .done {
                context.stroke(Self.feet, with: bill, style: StrokeStyle(lineWidth: 3, lineCap: .round, lineJoin: .round))
                context.translateBy(x: 0, y: -1)
            }
            if !single {
                let outline = StrokeStyle(lineWidth: size.width > 36 ? 4.6 : 5.8, lineJoin: .round)
                context.stroke(Self.bodyShape, with: coat, style: outline)
                context.stroke(Self.head, with: coat, style: outline)
            }
            context.fill(Self.bodyShape, with: down)
            context.fill(Self.head, with: down)
            context.fill(Self.bill, with: bill)
            context.fill(Self.brow, with: single ? .color(.primary.opacity(0.7)) : .color(ink.soft))
            if pose == .done {
                context.stroke(Self.shutEye, with: eye, style: StrokeStyle(lineWidth: 1.9, lineCap: .round))
            } else {
                context.fill(Path(ellipseIn: CGRect(x: 41.1, y: 18, width: 4.2, height: 4.8)), with: eye)
            }
            context.fill(Self.wing, with: coat)
        }
        .aspectRatio(66 / 64, contentMode: .fit)
        .accessibilityHidden(true)
    }

    private static let bodyShape = path("M4 43.5C12 41 20 36 27 33C36 29.5 48.5 30.5 49.5 40C50.5 50 41 57 28.5 57C16.5 57 8.5 51.5 4 43.5Z")
    private static let head = path("M23.5 38C26.5 33 25 28.5 24.6 22.5C24 13.5 30 7 38 7C46 7 51.6 12.6 51.4 20C51.2 27 48.4 31 49.4 40C44 47 28 46 23.5 38Z")
    private static let bill = path("M49.6 13.8C53.6 15.4 57 15 60 15.4C63.8 16 65.4 19.4 64.8 23C64.5 25.4 63.4 27.2 61.8 28C62 25.8 61.2 24.8 59 24.6C55.6 24.4 52 25 49 24.4C50.6 21 50.6 17.2 49.6 13.8Z")
    private static let brow = path("M32.4 15.2C36.6 12.4 43.6 12.6 48.8 16.4C48.4 18 47 18.2 45 18C41 17.6 37.4 18.4 34.4 18.6C31.8 18.8 30.6 16.6 32.4 15.2Z")
    private static let shutEye = path("M40.8 20.2C42 21.8 44.4 21.8 45.6 20.2")
    private static let wing = path("M0 39.5C9 36.5 19 32.5 29 33C38.5 33.5 42 38.5 38.5 43.5C34 50 22.5 50.5 12.5 46C15 45.4 17.4 44.4 19 43C12.5 43.8 5.5 42.6 0 39.5Z")
    private static let feet = path("M22.5 56L22.5 61.5L29 61.5M33.5 56L33.5 61.5L40 61.5")

    /// Reads the absolute M, C, L, and Z commands that bird.ts uses.
    static func path(_ source: String) -> Path {
        var path = Path()
        let commands = source.split { "MCLZ".contains($0) }
        var kinds = source.filter { "MCLZ".contains($0) }.makeIterator()
        for command in commands {
            let n = command.split(whereSeparator: { $0 == " " || $0 == "," }).compactMap { Double($0) }
            guard let kind = kinds.next() else { break }
            switch kind {
            case "M" where n.count == 2: path.move(to: CGPoint(x: n[0], y: n[1]))
            case "L" where n.count == 2: path.addLine(to: CGPoint(x: n[0], y: n[1]))
            case "C" where n.count == 6:
                path.addCurve(
                    to: CGPoint(x: n[4], y: n[5]),
                    control1: CGPoint(x: n[0], y: n[1]), control2: CGPoint(x: n[2], y: n[3])
                )
            default: break
            }
        }
        if source.hasSuffix("Z") { path.closeSubpath() }
        return path
    }
}
#endif
