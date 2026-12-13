import Testing
@testable import Lab86Mail

struct CommandShortcutTests {
    @Test
    func numberedShortcutsFollowTheSidebarOrder() {
        let shortcuts = PrimaryTab.commandShortcuts(showsFiles: true)
        #expect(shortcuts.map(\.tab) == [.today, .agents, .mail, .work, .calendar, .files])
        #expect(shortcuts.map(\.key) == ["1", "2", "3", "4", "5", "6"])
    }

    @Test
    func needsYouSitsUnderTodayWhileTheFeatureIsOn() {
        let shortcuts = PrimaryTab.commandShortcuts(showsFiles: true, showsNeedsYou: true)
        #expect(shortcuts.map(\.tab) == [.today, .needsYou, .agents, .mail, .work, .calendar, .files])
        #expect(shortcuts.map(\.key) == ["1", "2", "3", "4", "5", "6", "7"])
        #expect(PrimaryTab.sourceList(showsFiles: false, showsNeedsYou: true) == [.today, .needsYou, .agents, .mail, .work, .calendar])
        #expect(PrimaryTab.needsYou.title == "Needs you")
    }

    @Test
    func filesDropsOutWhenItsSwitchIsOff() {
        let shortcuts = PrimaryTab.commandShortcuts(showsFiles: false)
        #expect(shortcuts.map(\.tab) == [.today, .agents, .mail, .work, .calendar])
        #expect(shortcuts.map(\.key) == ["1", "2", "3", "4", "5"])
    }
}
