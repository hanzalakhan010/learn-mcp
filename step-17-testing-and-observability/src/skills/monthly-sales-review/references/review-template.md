# Monthly Sales Review Output Template

Keep the written summary under ~250 words so the charts and orders table remain the focus.

## Headline
- Period reviewed and reporting currency (from `get_company_settings`)
- Month revenue vs. prior month and vs. `salesThreshold` / quoted playbook target (state "not configured" if absent)
- Order count and average order value (from `answer_business_question` when fetched)

## Highlights
- Top products and top customers driving revenue (name IDs and figures from tool output only)
- Any slow-moving or unsold catalog items worth attention

## Policy & Sign-off Notes
- Note any quoted sign-off rules from `company-playbook` that apply to follow-up actions
- Cite `search_sales_policy` document + line if policy rules were checked

## Recommendations
- 2–3 specific, actionable next steps grounded in the numbers returned above
