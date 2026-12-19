import AppKit
import SwiftUI

// MARK: - Buttons

/// climbOS buttons: lime for the one main action, bordered for the rest, red for deleting.
struct ClimbButtonStyle: ButtonStyle {
    enum Kind { case primary, secondary, ghost, destructive }
    enum Size {
        case small, regular, large
        var height: CGFloat { switch self { case .small: 28; case .regular: 32; case .large: 40 } }
        var padding: CGFloat { switch self { case .small: 10; case .regular: 12; case .large: 16 } }
    }
    var kind = Kind.secondary
    var size = Size.regular

    func makeBody(configuration: Configuration) -> some View { Body_(configuration: configuration, kind: kind, size: size) }

    private struct Body_: View {
        let configuration: ButtonStyleConfiguration
        let kind: Kind
        let size: Size
        @Environment(\.isEnabled) private var isEnabled
        @Environment(\.accessibilityReduceMotion) private var reduceMotion
        @State private var isHovered = false

        private var ink: Color {
            switch kind { case .primary: Theme.limeInk; case .secondary: Theme.fg; case .ghost: isHovered ? Theme.fg : Theme.fg2; case .destructive: Theme.surface }
        }
        private var fill: Color {
            switch kind {
            case .primary: isHovered ? Theme.limeHover : Theme.lime
            case .secondary: isHovered ? Theme.surface2 : Theme.surface
            case .ghost: configuration.isPressed ? Theme.press : isHovered ? Theme.hover : .clear
            case .destructive: Theme.red
            }
        }
        var body: some View {
            let shape = RoundedRectangle(cornerRadius: Radius.control, style: .continuous)
            configuration.label
                .font(.uiMedium)
                .lineLimit(1)
                .foregroundStyle(ink)
                .padding(.horizontal, size.padding)
                .frame(height: size.height)
                .background(fill, in: shape)
                .overlay { if kind == .secondary { shape.strokeBorder(isHovered ? Theme.line3 : Theme.line2) } }
                .shadow(color: .black.opacity(kind == .ghost || !isEnabled ? 0 : 0.05), radius: 1, y: 1)
                .opacity(isEnabled ? 1 : 0.45)
                .scaleEffect(configuration.isPressed && !reduceMotion ? 0.97 : 1)
                .animation(.press, value: configuration.isPressed)
                .contentShape(shape)
                .onHover { isHovered = $0 }
        }
    }
}

extension ButtonStyle where Self == ClimbButtonStyle {
    static var climbPrimary: ClimbButtonStyle { ClimbButtonStyle(kind: .primary) }
    static var climbSecondary: ClimbButtonStyle { ClimbButtonStyle(kind: .secondary) }
    static var climbGhost: ClimbButtonStyle { ClimbButtonStyle(kind: .ghost) }
    static func climb(_ kind: ClimbButtonStyle.Kind, _ size: ClimbButtonStyle.Size = .regular) -> ClimbButtonStyle { ClimbButtonStyle(kind: kind, size: size) }
}

/// Text that acts as a link.
struct ClimbLinkStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.foregroundStyle(Theme.sage).underline(configuration.isPressed).contentShape(Rectangle())
            .pointerStyle(.link)
    }
}
extension ButtonStyle where Self == ClimbLinkStyle { static var climbLink: ClimbLinkStyle { ClimbLinkStyle() } }

/// An icon with its label beside it, spaced like climbOS.
struct IconLabel: View {
    let text: String
    let icon: IconName
    var size: CGFloat = 14
    init(_ text: String, _ icon: IconName, size: CGFloat = 14) { self.text = text; self.icon = icon; self.size = size }
    var body: some View { HStack(spacing: 6) { Icon(icon, size: size); Text(text) } }
}

/// A square button with only an icon, a tooltip and a spoken name.
struct IconButton: View {
    let title: String
    let icon: IconName
    var help: String
    var identifier: String
    var kind = ClimbButtonStyle.Kind.secondary
    let action: () -> Void

    var body: some View {
        Button(action: action) { Icon(icon, size: 14).frame(width: 8) }
            .buttonStyle(.climb(kind))
            .help(help)
            .accessibilityLabel(title)
            .accessibilityIdentifier(identifier)
    }
}

// MARK: - Fields

/// A text field with the climbOS border and its soft sage ring when focused.
struct ClimbField: View {
    let label: String
    @Binding var text: String
    var prompt = ""
    var lines: ClosedRange<Int> = 1...1
    var height = Metrics.control
    var secure = false
    var identifier = ""
    var focusOnAppear = false
    @FocusState private var isFocused: Bool

    var body: some View {
        Group {
            if secure { SecureField(label, text: $text, prompt: Text(prompt).foregroundStyle(Theme.fg3)) } else {
                TextField(label, text: $text, prompt: Text(prompt).foregroundStyle(Theme.fg3), axis: lines.upperBound > 1 ? .vertical : .horizontal)
                    .lineLimit(lines)
            }
        }
        .labelsHidden()
        .focused($isFocused)
        .modifier(FieldFrame(isFocused: isFocused, height: lines.upperBound > 1 ? nil : height))
        .onTapGesture { isFocused = true }
        .onAppear { if focusOnAppear { isFocused = true } }
        .accessibilityIdentifier(identifier)
    }
}

/// A number field in the same frame. Saves when the person leaves it or presses Return.
struct ClimbNumberField<F: ParseableFormatStyle>: View where F.FormatOutput == String, F.FormatInput: Equatable {
    let label: String
    @Binding var value: F.FormatInput
    let format: F
    var width: CGFloat = 96
    @FocusState private var isFocused: Bool

    var body: some View {
        TextField(label, value: $value, format: format)
            .labelsHidden()
            .multilineTextAlignment(.trailing)
            .monospacedDigit()
            .focused($isFocused)
            .modifier(FieldFrame(isFocused: isFocused, height: Metrics.control))
            .frame(width: width)
    }
}

private struct FieldFrame: ViewModifier {
    let isFocused: Bool
    let height: CGFloat?
    @Environment(\.isEnabled) private var isEnabled

    func body(content: Content) -> some View {
        let shape = RoundedRectangle(cornerRadius: Radius.control, style: .continuous)
        content
            .textFieldStyle(.plain)
            .font(.ui)
            .foregroundStyle(Theme.fg)
            .padding(.horizontal, 12)
            .padding(.vertical, height == nil ? 8 : 0)
            .frame(height: height)
            .background(Theme.surface, in: shape)
            .overlay { shape.strokeBorder(isFocused ? Theme.sage : Theme.line3) }
            .background { if isFocused { RoundedRectangle(cornerRadius: Radius.control + 3, style: .continuous).fill(Theme.sage.opacity(0.2)).padding(-3) } }
            .opacity(isEnabled ? 1 : 0.55)
            .contentShape(shape)
    }
}

/// A search field with a magnifier, a clear button and Escape to clear.
struct SearchField: View {
    @Binding var text: String
    var prompt = "Search"
    var hint: String?
    var fill = Theme.surface
    let identifier: String
    var focus: FocusState<Bool>.Binding

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: Radius.control, style: .continuous)
        HStack(spacing: 8) {
            Icon(.magnifyingGlass, size: 13).foregroundStyle(Theme.fg3)
            TextField(prompt, text: $text, prompt: Text(prompt).foregroundStyle(Theme.fg2))
                .textFieldStyle(.plain)
                .font(.ui)
                .focused(focus)
                .onExitCommand { if text.isEmpty { focus.wrappedValue = false } else { text = "" } }
                .accessibilityIdentifier(identifier)
            if !text.isEmpty {
                Button { text = "" } label: { Icon(.xmark, size: 11).foregroundStyle(Theme.fg2).frame(width: 18, height: 18).contentShape(Rectangle()) }
                    .buttonStyle(.plain).accessibilityLabel("Clear search")
            } else if let hint { Text(hint).font(.captionText).foregroundStyle(Theme.fg3) }
        }
        .padding(.horizontal, 10)
        .frame(height: Metrics.control)
        .background(fill, in: shape)
        .overlay { shape.strokeBorder(focus.wrappedValue ? Theme.sage : Theme.line2) }
        .contentShape(shape)
        .onTapGesture { focus.wrappedValue = true }
    }
}

/// A pop-up choice: the climbOS trigger, a native menu.
struct ClimbSelect<Value: Hashable, Options: RandomAccessCollection>: View where Options.Element == Value {
    let label: String
    @Binding var selection: Value
    let options: Options
    let title: (Value) -> String
    var width: CGFloat? = 220
    var identifier = ""

    var body: some View {
        Menu {
            Picker(label, selection: $selection) { ForEach(Array(options), id: \.self) { Text(title($0)).tag($0) } }
                .pickerStyle(.inline).labelsHidden()
        } label: {
            HStack(spacing: 8) {
                Text(title(selection)).lineLimit(1).truncationMode(.tail)
                if width != nil { Spacer(minLength: 0) }
                Icon(.chevronDown, size: 10).foregroundStyle(Theme.fg3)
            }
            .frame(width: width.map { $0 - 24 })
        }
        .menuStyle(.button)
        .buttonStyle(.climbSecondary)
        .menuIndicator(.hidden)
        .fixedSize()
        .accessibilityLabel(label)
        .accessibilityValue(title(selection))
        .accessibilityIdentifier(identifier)
    }
}

/// A thin filled bar for a share, a score or what is left.
struct Meter: View {
    let value: Double
    var total = 1.0
    var color = Theme.leaf
    var body: some View {
        GeometryReader { g in
            let share = total > 0 ? min(max(value / total, 0), 1) : 0
            Capsule().fill(Theme.press)
            if share > 0 { Capsule().fill(color).frame(width: max(6, g.size.width * share)) }
        }
        .frame(height: 6)
    }
}

// MARK: - Layout

/// The top of every screen: a title, one line under it and the actions, with tabs sitting on the divider.
struct PageHeader<Actions: View, Tabs: View>: View {
    let title: String
    var subtitle: String?
    @ViewBuilder var actions: Actions
    @ViewBuilder var tabs: Tabs

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(alignment: .bottom, spacing: 16) {
                VStack(alignment: .leading, spacing: 4) {
                    Text(title).font(.pageTitle).foregroundStyle(Theme.fg).accessibilityAddTraits(.isHeader)
                    if let subtitle, !subtitle.isEmpty { Text(subtitle).font(.bodyText).foregroundStyle(Theme.fg2).monospacedDigit().help(subtitle) }
                }
                .lineLimit(1)
                Spacer(minLength: 0)
                HStack(spacing: 8) { actions }.layoutPriority(1)
            }
            .frame(minHeight: 50)
            .padding(.horizontal, Metrics.gutter)
            .padding(.top, 20)
            .padding(.bottom, Tabs.self == EmptyView.self ? 16 : 8)
            tabs.padding(.horizontal, Metrics.gutter)
            Theme.line2.frame(height: 1)
        }
    }
}
extension PageHeader where Tabs == EmptyView {
    init(title: String, subtitle: String? = nil, @ViewBuilder actions: () -> Actions) {
        self.init(title: title, subtitle: subtitle, actions: actions, tabs: { EmptyView() })
    }
}

/// Underlined tabs that sit on the header's divider.
struct TabStrip<Tab: Hashable>: View {
    let tabs: [(tab: Tab, title: String, identifier: String)]
    @Binding var selection: Tab

    var body: some View {
        HStack(spacing: 20) {
            ForEach(tabs, id: \.tab) { item in
                TabButton(title: item.title, isSelected: selection == item.tab) { selection = item.tab }
                    .accessibilityIdentifier(item.identifier)
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Pages")
    }
    private struct TabButton: View {
        let title: String
        let isSelected: Bool
        let action: () -> Void
        @State private var isHovered = false
        var body: some View {
            Button(action: action) {
                Text(title).font(.ui).foregroundStyle(isSelected || isHovered ? Theme.fg : Theme.fg2)
                    .frame(height: 36)
                    .overlay(alignment: .bottom) { if isSelected { Theme.fg.frame(height: 2) } }
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .onHover { isHovered = $0 }
            .accessibilityAddTraits(isSelected ? .isSelected : [])
        }
    }
}

/// A titled part of a page.
struct PageSection<Content: View>: View {
    let title: String
    var note: String?
    @ViewBuilder var content: Content
    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(.sectionTitle).foregroundStyle(Theme.fg).accessibilityAddTraits(.isHeader)
                if let note { Text(note).font(.meta).foregroundStyle(Theme.fg2).fixedSize(horizontal: false, vertical: true) }
            }
            content
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

struct Panel<Content: View>: View {
    @ViewBuilder var content: Content
    var body: some View { content.padding(16).frame(maxWidth: .infinity, alignment: .leading).card() }
}

/// A card of settings rows with hairlines between them, a title above and a note below.
struct FormCard<Content: View, Note: View>: View {
    var title: String?
    @ViewBuilder var content: Content
    @ViewBuilder var note: Note

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if let title { Text(title).font(.sectionTitle).foregroundStyle(Theme.fg).accessibilityAddTraits(.isHeader) }
            VStack(alignment: .leading, spacing: 0) {
                Group(subviews: content) { rows in
                    ForEach(Array(rows.enumerated()), id: \.element.id) { i, row in
                        if i > 0 { Theme.line.frame(height: 1) }
                        row.padding(.horizontal, 16).padding(.vertical, 10)
                    }
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .card()
            note.font(.meta).foregroundStyle(Theme.fg2).fixedSize(horizontal: false, vertical: true)
        }
    }
}
extension FormCard where Note == EmptyView {
    init(title: String? = nil, @ViewBuilder content: () -> Content) { self.init(title: title, content: content, note: { EmptyView() }) }
}
extension FormCard where Note == Text {
    init(title: String? = nil, note: String, @ViewBuilder content: () -> Content) { self.init(title: title, content: content, note: { Text(note) }) }
}

/// One row of a `FormCard`: what it is on the left, its control on the right.
struct FormRow<Control: View>: View {
    let title: String
    @ViewBuilder var control: Control
    var body: some View {
        HStack(spacing: 16) {
            Text(title).font(.ui).foregroundStyle(Theme.fg)
            Spacer(minLength: 0)
            control
        }
        .frame(minHeight: Metrics.control)
    }
}

/// What a screen shows when it has nothing: an icon tile, a title, a sentence and what to do.
struct EmptyState<Actions: View>: View {
    let icon: IconName
    let title: String
    var message: String?
    @ViewBuilder var actions: Actions
    var body: some View {
        VStack(spacing: 8) {
            Icon(icon, size: 18).foregroundStyle(Theme.fg3).frame(width: 40, height: 40).card(Radius.control, fill: Theme.surface2).padding(.bottom, 4)
            Text(title).font(.titleText).foregroundStyle(Theme.fg)
            if let message { Text(message).font(.bodyText).foregroundStyle(Theme.fg2).multilineTextAlignment(.center).frame(maxWidth: 420).fixedSize(horizontal: false, vertical: true) }
            HStack(spacing: 8) { actions }.padding(.top, 8)
        }
        .padding(.vertical, 48).padding(.horizontal, 24)
        .frame(maxWidth: .infinity)
    }
}
extension EmptyState where Actions == EmptyView {
    init(icon: IconName, title: String, message: String? = nil) { self.init(icon: icon, title: title, message: message, actions: { EmptyView() }) }
}

/// A small colored word, such as a severity.
struct Tag: View {
    let text: String
    var icon: IconName?
    var ink = Theme.fg2
    var fill = Theme.hover
    var body: some View {
        HStack(spacing: 4) { if let icon { Icon(icon, size: 11) }; Text(text) }
            .font(.metaMedium).foregroundStyle(ink).lineLimit(1)
            .padding(.horizontal, 7).frame(height: 22)
            .background(fill, in: RoundedRectangle(cornerRadius: Radius.chip, style: .continuous))
            .fixedSize()
    }
}

// MARK: - Navigation

/// One navigation row. The selected one is a white tile with a sage icon.
struct NavigationRow: View {
    let title: String
    let icon: IconName
    let isSelected: Bool
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 8) {
                Icon(icon).foregroundStyle(isSelected ? Theme.sage : Theme.fg2)
                Text(title).font(isSelected ? .uiMedium : .ui).lineLimit(1)
                Spacer(minLength: 4)
            }
        }
        .buttonStyle(NavigationRowStyle(isSelected: isSelected))
        .accessibilityAddTraits(isSelected ? .isSelected : [])
    }
}

struct NavigationRowStyle: ButtonStyle {
    let isSelected: Bool
    var height = Metrics.row
    func makeBody(configuration: Configuration) -> some View { Row(configuration: configuration, isSelected: isSelected, height: height) }

    private struct Row: View {
        let configuration: ButtonStyleConfiguration
        let isSelected: Bool
        let height: CGFloat
        @State private var isHovered = false
        var body: some View {
            let shape = RoundedRectangle(cornerRadius: Radius.chip, style: .continuous)
            configuration.label
                .foregroundStyle(isSelected || isHovered ? Theme.fg : Theme.fg2)
                .padding(.horizontal, 10)
                .frame(height: height)
                .background {
                    if isSelected { shape.fill(Theme.surface).shadow(color: .black.opacity(0.05), radius: 1, y: 1) } else if isHovered { shape.fill(configuration.isPressed ? Theme.press : Theme.hover) }
                }
                .overlay { if isSelected { shape.strokeBorder(Theme.line) } }
                .contentShape(shape)
                .onHover { isHovered = $0 }
        }
    }
}

/// Lets Settings run its content under a transparent title bar, keeping the real traffic lights. The Settings
/// scene can't take `.windowStyle(.hiddenTitleBar)`.
struct TransparentTitleBar: NSViewRepresentable {
    func makeNSView(context: Context) -> NSView { WindowHook() }
    func updateNSView(_ view: NSView, context: Context) {}

    private final class WindowHook: NSView {
        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            guard let window else { return }
            window.styleMask.insert(.fullSizeContentView)
            window.titlebarAppearsTransparent = true
            window.titleVisibility = .hidden
        }
    }
}
