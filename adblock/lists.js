// Filter lists shipped in rules/ (ids must match declarative_net_request in manifest.json)
self.ADBLOCK_LISTS = [
  {
    "id": "8C13E995-8F06-4927-BEA7-6C845FB7EEBF",
    "type": "ads",
    "languages": [
      "en"
    ],
    "title": "EasyList",
    "homepage": "https://easylist.to/",
    "url": "https://easylist-downloads.adblockplus.org/v3/full/easylist.txt",
    "mv2_url": "https://easylist-downloads.adblockplus.org/easylist.txt",
    "diff_url": "https://easylist-downloads.adblockplus.org/v3/diff/easylist/449fc263c7cc7f0e39f001190c903b72897f0a4f.json",
    "expires": "1 hours (update frequency)",
    "rule_count": 55233
  },
  {
    "id": "D4028CDD-3D39-4624-ACC7-8140F4EC3238",
    "type": "circumvention",
    "title": "ABP filters",
    "homepage": "https://gitlab.com/eyeo/anti-cv/abp-filters-anti-cv",
    "url": "https://easylist-downloads.adblockplus.org/v3/full/abp-filters-anti-cv.txt",
    "mv2_url": "https://easylist-downloads.adblockplus.org/abp-filters-anti-cv.txt",
    "diff_url": "https://easylist-downloads.adblockplus.org/v3/diff/abp-filters-anti-cv/449fc263c7cc7f0e39f001190c903b72897f0a4f.json",
    "expires": "1 hours (update frequency)",
    "rule_count": 3780
  }
];
