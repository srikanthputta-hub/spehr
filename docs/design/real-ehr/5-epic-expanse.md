# What Epic and MEDITECH Expanse look like, and what SPEHR takes from them

From training guides that hospitals publish for their own staff (sources at the end), read as text with descriptions of
the pictures. Exact colours and pixel sizes are not in them, so none are claimed here.

SPEHR takes the structure and the way of working, which hospital systems have in common. It does not take product names,
logos, icon sets, colour schemes or wording that belongs to a vendor, so nobody can mistake it for their product.

## How the two are laid out

| Part               | Epic                                                                                                                                                                                                                                                                              | Expanse                                                                                                                                                                                             |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Top                | Menu button, toolbar of shortcuts for the role, print, log out                                                                                                                                                                                                                    | Return to, Home, then Chart, Document, Orders, Discharge, Sign (count), Workload (count), Menu, Close                                                                                               |
| Open patients      | One tab for each open chart, closable                                                                                                                                                                                                                                             | "Return to" list of open screens; recently accessed patients with "Close chart"                                                                                                                     |
| Who the patient is | Column on the left of the chart that never leaves: name, age, sex, date of birth, MRN, bed, code status, isolation, attending, allergies, admitted and day, class, principal problem, height, weight, new results in 24 h, active medicines by kind. Items open the matching page | Region on the right of the chart that never leaves: name, sex, age, date of birth, MRN, status, location, height, weight, account; then chart search, special indicators, allergies, home medicines |
| Parts of the chart | Row of activity tabs: Summary, Chart Review, Results, MAR, Flowsheets, Notes, Orders, Discharge; the rest under More                                                                                                                                                              | Row of tabs: Summary, Diagnostics, Provider notes, Nurse and allied health, Medications, History and problems, Flowsheets, Administrative                                                           |
| Summary            | Reports chosen from a row of buttons: Overview, Vitals, Intake and output, Labs                                                                                                                                                                                                   | Two columns of widgets                                                                                                                                                                              |
| Patient list       | Folders of lists on the left, table on the right, and below it a report about the selected patient, so the chart need not be opened                                                                                                                                               | Two-line rows: name and bed; MRN, birth date, age, sex; reason and length of stay; provider; comment; then LAB, IMG, NOTE, bold when new and bold red when abnormal                                 |
| Orders             | Active orders grouped by kind with Modify, Hold, Discontinue at the end of each line. New and changed orders collect in a pane on the right until Sign                                                                                                                            | Medicines above other orders, each opened with a chevron. Unsigned lines stand out, the Sign button shows their number                                                                              |
| Medicines given    | Hours across, medicines down; filters All, Due, Scheduled, Continuous, As needed. Due, given, overdue and held look different, with a legend                                                                                                                                      | The same grid                                                                                                                                                                                       |
| Flowsheets         | Groups on the left, times across, values typed into cells, then filed                                                                                                                                                                                                             | Groups that open and close                                                                                                                                                                          |
| A nurse's shift    | Patients down, hours across, tasks and medicines at their hour                                                                                                                                                                                                                    | Worklist                                                                                                                                                                                            |

## What this means for SPEHR

1. **Patient column.** From 1024 px wide the chart has a fixed column on the left with everything in the table above that
   SPEHR records, each item a link to its page. Below that width, and on paper, the banner stays.
2. **Open patients** as tabs under the application bar, each with a close button. The first tab is the page they were
   opened from.
3. **One row of tabs in the chart**, with the actions Orders, Document, Discharge, Sign, Workload at its end.
4. **Patient lists** are two-line rows with Results, Imaging and Notes markers: plain when there is something, bold when
   new, bold red with a word when critical, empty when there is nothing. The selected patient is summarised beside or below the
   list; a double click or the name opens the chart.
5. **Orders** wait in a pane on the right until they are signed. Active orders are grouped by kind with their actions at the end
   of the line.
6. **Medicines given** on an hour grid with filters, a legend and a line for now.
7. **Results and flowsheets** with groups to choose from on the left and times across.
8. **A nurse's shift** as patients by hour.
9. **Work queues** as in `routes/pharmacy-queue.tsx`.

## Sources

- [Catholic Health Buffalo, provider quick guides](https://medstaff.chsbuffalo.org/wp-content/uploads/2020/11/Medicine-Provider-Quick-Guides-Epic-v5-002.pdf)
- [Methodist (methodistmd.org), inpatient nurse efficiency tips](https://www.methodistmd.org/files/epic/Day-in-the-Life/Acute-Nursing-Support-Staff/Inpatient_Nurse_Top_Efficiency.pdf)
- [Aspirus, inpatient nurse guided practice](https://aspirus.org/Uploads/public/Documents/Integration/TrainingMaterials/IP%20Nurse%20-%20Guided%20Practice%20-%20Sam%20and%20Neal.pdf)
- [Rady Children's, patient column tip sheet](https://www.rchsd.org/documents/2020/12/pediatric-grand-rounds-storyboard-tip-sheet.pdf/)
- [University Hospitals, navigating the record](https://sccnetwork.uhhospitals.org/media/7015/navigating-epic.pdf)
- [Interior Health, Expanse web chart guide](https://www.interiorhealth.ca/sites/default/files/PDFS/expanse-web-patient-chart-navigation-and-qrg.pdf)
- [CereCore, Expanse 2.1 to 2.2 for nurses](https://resources.cerecore.net/meditech-expanse-2.1-to-2.2-what-will-nurses-think)
