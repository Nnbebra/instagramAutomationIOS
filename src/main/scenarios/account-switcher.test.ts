import { describe, expect, it } from 'vitest';
import { canDismissInstagramAccountPopover } from './account-switcher.js';

const ipadSize = { width: 768, height: 1024 };

const accountPopoverXml = `
<XCUIElementTypeApplication name="Instagram">
  <XCUIElementTypeOther name="PopoverDismissRegion" label="закрыть всплывающее меню" visible="true" x="-768" y="-1024" width="2304" height="3072"/>
  <XCUIElementTypeButton name="user-switch-title-button" label="gloomycod13166" visible="false" x="272" y="20" width="212" height="50"/>
  <XCUIElementTypeTable name="account-switcher-table" visible="true" x="48" y="678" width="672" height="192"/>
  <XCUIElementTypeCell name="user_row" label="gloomycod13166" visible="true" x="48" y="690" width="672" height="60"/>
</XCUIElementTypeApplication>`;

describe('iPad Instagram account popover dismissal precondition', () => {
  it('allows tapping the explicit dismiss overlay only with a visible account sheet', () => {
    expect(canDismissInstagramAccountPopover(accountPopoverXml, ipadSize)).toBe(true);
  });

  it('does not dismiss when the popover is absent or the visible table is unrelated', () => {
    expect(canDismissInstagramAccountPopover(
      accountPopoverXml.replace('visible="true" x="-768"', 'visible="false" x="-768"'), ipadSize,
    )).toBe(false);
    expect(canDismissInstagramAccountPopover(
      accountPopoverXml.replace('name="user-switch-title-button"', 'name="unrelated-title"'), ipadSize,
    )).toBe(false);
    expect(canDismissInstagramAccountPopover(
      accountPopoverXml.replace('x="48" y="678" width="672" height="192"', 'x="48" y="100" width="672" height="192"'), ipadSize,
    )).toBe(false);
  });
});
