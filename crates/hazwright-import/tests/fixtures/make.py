"""Makes the sample files the tests read. Every word in them is made up.

The layouts imitate what PHA programs and teams commonly export: title rows,
"Node:" lines, merged cells, two sets of ratings, several safeguards in a box.
Run from this folder:  python3 make.py   (needs openpyxl and python-docx)
"""
import json

import docx
import openpyxl
from openpyxl.comments import Comment

HEAD = ["Deviation", "Possible Causes", "Consequences", "S", "L", "RR",
        "Existing Safeguards", "S", "L", "RR", "Recommendations", "Responsibility"]

# ---- a workbook with one sheet for each node ----
book = openpyxl.Workbook()
sheet = book.active
sheet.title = "Node 1"
sheet.append(["Example Chemical Co. HAZOP (made up)"])
sheet.append(["Node: 1. Feed line from tank T-101"])
sheet.append(["Design Intent: Move 20 m3/h of solvent to the reactor"])
sheet.append(["", "", "", "Unmitigated", "", "", "", "Mitigated"])
sheet.append(HEAD)
sheet.append(["No flow", "Pump P-101 stops", "Reactor starves; off-spec batch", 3, "C", "High",
              "Low flow alarm FAL-101\nOperator round", 3, "B", "Medium", "Add standby pump", "A. Example"])
sheet.append([None, None, None, None, None, None, "Standby procedure SOP-7"])
sheet.append([None, "Valve V-1 closed in error", "Pump deadheads; seal damage", 4, "C", "High",
              "• Locked-open valve list", 4, "A", "Medium", "Fit minimum-flow line", "B. Example"])
sheet.append(["More flow", "Control valve fails open", "Reactor overfills", "Very bad", "C", "High",
              "High level trip", 4, "B", "Medium"])
sheet.merge_cells("A6:A8")
sheet["B6"].comment = Comment("check this", "me")
two = book.create_sheet("Node 2")
two.append(HEAD)
two.append(["High pressure", "Blocked outlet", "Vessel rupture", 5, "B", "High",
            "Relief valve PSV-201", 5, "A", "Medium", "Add standby pump", "A. Example"])
actions = book.create_sheet("Actions")
actions.append(["No.", "Recommendation", "Owner", "Status"])
actions.append([1, "Add standby pump", "A. Example", "Open"])
book.save("worksheet.xlsx")

# ---- a Word report: a heading before each table ----
report = docx.Document()
report.add_paragraph("Example HAZOP report (made up)")
report.add_paragraph("Node: Storage tank T-200")
for deviation, rows in [
    ("High level", [("Operator overfills", "Spill to bund", "Level alarm LAH-200", "Add high level trip"),
                    ("", "", "Bund", "")]),
    ("Low level", [("Outlet left open", "Pump runs dry", "", "Add low level alarm")]),
]:
    report.add_paragraph(f"Deviation: {deviation}")
    table = report.add_table(rows=1 + len(rows), cols=4)
    for i, words in enumerate(["Cause", "Consequence", "Safeguards", "Recommendations"]):
        table.rows[0].cells[i].text = words
    for r, row in enumerate(rows):
        for i, words in enumerate(row):
            table.rows[r + 1].cells[i].text = words
    if len(rows) > 1:  # the cause and consequence run down both rows
        for i in (0, 1):
            table.cell(1, i).merge(table.cell(2, i))
report.save("report.docx")

# ---- a web page saved with the name .xls, as some programs do ----
open("web-page.xls", "w", encoding="utf-8").write("""<!DOCTYPE html>
<html><head><title>x</title><style>td{color:red}</style></head><body>
<h2>Node: Boiler B-1</h2>
<table border="1">
 <thead><tr><th>Guide Word</th><th>Parameter</th><th>Cause</th><th>Consequence</th><th>Safeguards</th></tr></thead>
 <tbody>
  <tr><td rowspan="2">Low</td><td rowspan="2">Level</td><td>Feedwater pump fails</td>
      <td>Tube damage</td><td>Low water cut-out<br>Second pump</td></tr>
  <tr><td>Blowdown left open</td><td>Tube damage</td><td>Low water cut-out</td></tr>
 </tbody>
</table></body></html>
""")

# ---- Excel's XML spreadsheet ----
def cell(words, extra=""):
    return f'<Cell{extra}><Data ss:Type="String">{words}</Data></Cell>'

rows = [
    "".join(map(cell, ["Node", "Deviation", "Cause", "Safeguards"])),
    cell("Cooler E-1", ' ss:MergeDown="1"') + cell("High temperature") + cell("Cooling water lost") + cell("TAH-1 &amp; trip"),
    cell("No flow", ' ss:Index="2"') + cell("Strainer blocked"),
]
open("xml-sheet.xml", "w", encoding="utf-8").write(
    '<?xml version="1.0"?>\n<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" '
    'xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet"><Worksheet ss:Name="HAZOP"><Table>'
    + "".join(f"<Row>{r}</Row>" for r in rows) + "</Table></Worksheet></Workbook>")

# ---- a CSV in the old Windows character set, with semicolons ----
open("windows.csv", "wb").write(
    "Node;Deviation;Cause;Consequence;Safeguards;Note\r\n"
    "Line 5;No flow;Filter blocked;Loss of 50 °C feed;\"Filter ΔP alarm\";seen on site\r\n"
    .replace("Δ", "d").encode("cp1252"))

# ---- an Open-PHA study with ratings and a LOPA scenario ----
def blank(**values):
    return {"ID": "empty", **values}

severities, intersections = [], []
for kind, prefix in (("Safety", "s"), ("Environment", "e")):
    for n, (code, name, tmel) in enumerate([("3", "Severe", "1E-5"), ("2", "Serious", "1E-4"), ("1", "Minor", "1E-2")]):
        severities.append({"ID": f"{prefix}{3 - n}", "Severity_Type": kind, "Code": code, "RM_Description": name,
                           "RM_Tmel": tmel})
likelihoods = [{"ID": f"f{n}", "Code": code, "RM_Description": name, "Frequency": f}
               for n, (code, name, f) in enumerate([("L", "Low", "1E-3"), ("M", "Medium", "1E-2"), ("H", "High", "1E-1")], 1)]
for s in severities:
    for n, l in enumerate(likelihoods, 1):
        score = int(s["Code"]) + n
        intersections.append({"ID": f"x{s['ID']}{l['ID']}", "Severity_ID": s["ID"], "Likelihood_ID": l["ID"],
                              "Risk_Rank_ID": "k3" if score >= 5 else "k2" if score >= 4 else "k1"})
study = {
    "Overview": {"Study_Name": "Made-up study", "Facility": "Example plant"},
    "Settings": {"Encrypt": False},
    "Team_Members": [{"ID": "t1", "Name": "A. Example", "Title": "Facilitator"}],
    "Sessions": [{"ID": "d1", "Date": "2021-03-02", "Session": "Day 1", "Facilitator_ID": "t1"}],
    "Nodes": [{
        "ID": "n1", "Node_Description": "Reactor R-1", "Intention": "React A with B", "Design_Conditions": "10 barg",
        "A_New_Field": "kept too",
        "Deviations": [{
            "ID": "v1", "Deviation": "High pressure", "Guide_Word": "High", "Parameter": "Pressure",
            "Design_Intent": "Stay below 8 barg",
            "Causes": [{
                "ID": "c1", "Cause": "Cooling fails", "Frequency": "0.1",
                "Enabling_Events": [{"ID": "q1", "EE_Description": "Exothermic step running", "EE_Probability": "0.5"}],
                "Consequences": [{
                    "ID": "o1", "Consequence": "Vessel rupture",
                    "Consequence_Severity_ID_Before_Safeguards": "s3", "Likelihood_ID_Before_Safeguards": "f3",
                    "Risk_Rank_ID_Before_Safeguards": "k3",
                    "Consequence_Severity_ID": "e3", "Likelihood_ID": "f1", "Risk_Rank_ID": "k1",
                    "Lopa_Required": "true", "Tmel": "1E-5", "Mel": "5E-4",
                    "Conditional_Modifiers": [{"ID": "m1", "CM_Description": "Someone nearby", "CM_Probability": "0.3"}],
                    "Safeguard_IDs": [{"ID": "g1"}, {"ID": "g2"}],
                    "Pha_Recommendation_IDs": [{"ID": "r1"}],
                }],
            }, blank(Cause="", Consequences=[blank(Consequence="", Mel="0", Lopa_Required="false")])],
        }],
    }],
    "Safeguards": [
        {"ID": "g1", "Safeguard": "Relief valve PSV-1", "Is_Ipl": "true", "Pfd": "0.01", "Ipl_Tag": "PSV-1",
         "Safeguard_Independent": "true", "Safeguard_Auditable": "true", "Safeguard_Effective": "true"},
        {"ID": "g2", "Safeguard": "Operator watches gauge", "Is_Ipl": "false", "Pfd": ""},
        {"ID": "g3", "Safeguard": "Nobody uses this one", "Is_Ipl": "false"},
    ],
    "Pha_Recommendations": [{"ID": "r1", "Pha_Recommendation": "Add a high pressure trip",
                             "Pha_Recommendation_Priority": "High", "Pha_Recommendation_Responsible_Party": "B. Example"}],
    "Risk_Criteria": {
        "Likelihoods": likelihoods, "Severities": severities, "Intersections": intersections,
        "Risk_Rankings": [
            {"ID": "k3", "RM_Description": "High", "Color": "Red", "Priority": "1", "Required_Lopa_Credits": "2"},
            {"ID": "k2", "RM_Description": "Medium", "Color": "Yellow", "Priority": "2", "Required_Lopa_Credits": "1"},
            {"ID": "k1", "RM_Description": "Low", "Color": "Green", "Priority": "3", "Required_Lopa_Credits": "0"},
        ],
    },
}
json.dump(study, open("made-up.opha", "w", encoding="utf-8"), indent=1)
