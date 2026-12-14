enum DocumentClassification {
  public('Public', 'Available through ordinary authenticated access.'),
  internal('Internal', 'For authorized municipal personnel.'),
  confidential('Confidential', 'Limited to authorized document participants.'),
  restricted('Restricted', 'Limited to people with a specific responsibility.');

  const DocumentClassification(this.label, this.description);

  final String label;
  final String description;

  static DocumentClassification? fromJson(Object? value) {
    if (value == null) return internal;
    for (final level in values) {
      if (level.name == value) return level;
    }
    return null;
  }
}
