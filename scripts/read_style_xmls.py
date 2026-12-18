import glob, re

xml_files = glob.glob('test-results/live-run-2026-09-29T18-36-21-574Z/iphone/style-xml-*.xml')
for f in xml_files:
    with open(f, 'r', encoding='utf-8') as fp:
        content = fp.read()
    btns = re.findall(r'<XCUIElementTypeButton\b[^>]*>', content)
    for b in btns:
        if '310' in b and '370' in b:
            name_m = re.search(r'name="([^"]*)"', b)
            val_m = re.search(r'value="([^"]*)"', b)
            name = name_m.group(1) if name_m else ''
            val = val_m.group(1) if val_m else ''
            print(f"{f[-25:]} -> name: {name.encode('unicode_escape').decode('ascii')}, val: {val.encode('unicode_escape').decode('ascii')}")
