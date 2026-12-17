import Testing
@testable import Lab86Mail

struct CommandShortcutTests {
    @Test
    func numberedShortcutsKeepTheirExistingDestinations() {
        let shortcuts = PrimaryTab.commandShortcuts(showsFiles: true)
        #expect(shortcuts.map(\.tab) == [.today, .mail, .work, .calendar, .files])
        #expect(shortcuts.map(\.key) == ["1", "2", "3", "4", "5"])
    }

    @Test
    func needsYouRemainsReachableWhenEnabled() {
        let shortcuts = PrimaryTab.commandShortcuts(showsFiles: true, showsNeedsYou: true)
        #expect(shortcuts.map(\.tab) == [.today, .needsYou, .mail, .work, .calendar, .files])
        #expect(shortcuts.map(\.key) == ["1", "2", "3", "4", "5", "6"])
        #expect(PrimaryTab.tools(showsNeedsYou: true) == [.work, .needsYou, .agents])
        #expect(PrimaryTab.needsYou.title == "Needs you")
    }

    @Test
    func filesDropsOutWhenItsSwitchIsOff() {
        let shortcuts = PrimaryTab.commandShortcuts(showsFiles: false)
        #expect(shortcuts.map(\.tab) == [.today, .mail, .work, .calendar])
        #expect(shortcuts.map(\.key) == ["1", "2", "3", "4"])
    }
}
