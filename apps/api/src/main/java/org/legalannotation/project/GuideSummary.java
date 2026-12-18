package org.legalannotation.project;

import java.util.UUID;

// 指南列表、本人分派和定稿导出共用冻结版本摘要，不包含个人阅读状态。
record GuideSummary(UUID guide_version_id, String version, String rules_sha256) {}
