import 'package:flutter/material.dart';
import 'package:hrms_plaridel/features/docutracker/data/dto/docutracker_api_result.dart';
import 'package:hrms_plaridel/features/docutracker/data/repositories/docutracker_repository.dart';
import 'package:hrms_plaridel/features/docutracker/models/document_release.dart';
import 'package:hrms_plaridel/features/docutracker/theme/docutracker_tokens.dart';

typedef DocuTrackerReleasePoliciesLoader =
    Future<List<DocuTrackerReleasePolicy>> Function();

typedef DocuTrackerReleasePolicySaver =
    Future<DocuTrackerResult<DocuTrackerReleasePolicy>> Function({
      required String documentType,
      required bool requiresRelease,
    });

/// Admin toggle: whether approved documents of [documentType] wait for an
/// authorized release to a department. Saved immediately, separately from
/// the workflow version, and applied at the next final approval.
class DocuTrackerReleasePolicyTile extends StatefulWidget {
  const DocuTrackerReleasePolicyTile({
    super.key,
    required this.documentType,
    this.loadPolicies,
    this.savePolicy,
  });

  final String documentType;
  final DocuTrackerReleasePoliciesLoader? loadPolicies;
  final DocuTrackerReleasePolicySaver? savePolicy;

  @override
  State<DocuTrackerReleasePolicyTile> createState() =>
      _DocuTrackerReleasePolicyTileState();
}

class _DocuTrackerReleasePolicyTileState
    extends State<DocuTrackerReleasePolicyTile> {
  bool? _requiresRelease;
  bool _saving = false;
  String? _error;

  DocuTrackerReleasePoliciesLoader get _load =>
      widget.loadPolicies ?? DocuTrackerRepository.instance.getReleasePolicies;

  DocuTrackerReleasePolicySaver get _save =>
      widget.savePolicy ?? DocuTrackerRepository.instance.setReleasePolicy;

  @override
  void initState() {
    super.initState();
    _fetch();
  }

  Future<void> _fetch() async {
    try {
      final policies = await _load();
      if (!mounted) return;
      final policy = policies
          .where((p) => p.documentType == widget.documentType)
          .firstOrNull;
      setState(() => _requiresRelease = policy?.requiresRelease ?? false);
    } catch (error) {
      if (!mounted) return;
      setState(() => _error = error.toString().replaceFirst('Exception: ', ''));
    }
  }

  Future<void> _toggle(bool value) async {
    final previous = _requiresRelease;
    setState(() {
      _requiresRelease = value;
      _saving = true;
      _error = null;
    });
    final result = await _save(
      documentType: widget.documentType,
      requiresRelease: value,
    );
    if (!mounted) return;
    setState(() {
      _saving = false;
      if (result is DocuTrackerFailure<DocuTrackerReleasePolicy>) {
        _requiresRelease = previous;
        _error = result.message;
      }
    });
  }

  @override
  Widget build(BuildContext context) {
    final value = _requiresRelease;
    final muted = DocuTrackerTokens.textMutedOf(context);
    return DecoratedBox(
      decoration: BoxDecoration(
        color: DocuTrackerTokens.surfaceOf(context),
        borderRadius: BorderRadius.circular(DocuTrackerTokens.radiusLg),
        border: Border.all(color: DocuTrackerTokens.borderSubtleOf(context)),
        boxShadow: [
          BoxShadow(
            color: Colors.black.withValues(
              alpha: DocuTrackerTokens.isDark(context) ? 0.18 : 0.03,
            ),
            blurRadius: 10,
            offset: const Offset(0, 2),
          ),
        ],
      ),
      child: Material(
        color: Colors.transparent,
        clipBehavior: Clip.antiAlias,
        borderRadius: BorderRadius.circular(DocuTrackerTokens.radiusLg),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          mainAxisSize: MainAxisSize.min,
          children: [
            SwitchListTile(
              key: const ValueKey('docutracker-release-policy-switch'),
              contentPadding: const EdgeInsets.symmetric(
                horizontal: 14,
                vertical: 6,
              ),
              secondary: Container(
                width: 30,
                height: 30,
                alignment: Alignment.center,
                decoration: BoxDecoration(
                  color: DocuTrackerTokens.brandSoftOf(context),
                  borderRadius: BorderRadius.circular(8),
                ),
                child: const Icon(
                  Icons.outbox_outlined,
                  size: 16,
                  color: DocuTrackerTokens.brand,
                ),
              ),
              activeThumbColor: DocuTrackerTokens.brand,
              isThreeLine: true,
              title: Text(
                'Require release after final approval',
                maxLines: 2,
                overflow: TextOverflow.ellipsis,
                style: TextStyle(
                  fontSize: 13.5,
                  fontWeight: FontWeight.w800,
                  color: DocuTrackerTokens.textPrimaryOf(context),
                ),
              ),
              subtitle: Padding(
                padding: const EdgeInsets.only(top: 3),
                child: Text(
                  'Approved documents wait until an authorized user releases them '
                  'to a department. Applies to documents approved from now on.',
                  style: TextStyle(fontSize: 12, height: 1.35, color: muted),
                ),
              ),
              value: value ?? false,
              onChanged: value == null || _saving ? null : _toggle,
            ),
            if (_error != null)
              Padding(
                padding: const EdgeInsets.fromLTRB(14, 0, 14, 12),
                child: Text(
                  _error!,
                  style: TextStyle(
                    fontSize: 12,
                    fontWeight: FontWeight.w600,
                    color: Theme.of(context).colorScheme.error,
                  ),
                ),
              ),
          ],
        ),
      ),
    );
  }
}
